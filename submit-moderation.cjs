'use strict';

const { createHash, createPrivateKey, createPublicKey, sign } = require('node:crypto');
const embeddedImage = /\[DM_IMAGE\](https?:\/\/[^\s\[]+)\[\/DM_IMAGE\]|data:image\/(?:jpeg|png|webp|gif);base64,[a-z0-9+/=]+|https?:\/\/[^\s<>"'\]]+\.(?:jpe?g|png|webp|gif|bmp)(?=$|[\s<>"'\]])/gi;

function failure(message, status) {
  return Object.assign(new Error(message), { status, quiet: true });
}

async function classify(apiKey, input, expected) {
  let data;
  try {
    const response = await fetch('https://api.openai.com/v1/moderations', {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + apiKey, 'Content-Type': 'application/json' },
      body: JSON.stringify({ model: 'omni-moderation-latest', input }),
      signal: AbortSignal.timeout(8000)
    });
    if (response.ok) data = await response.json();
  } catch {
    // A temporary provider failure must not publish unchecked content.
  }
  if (!Array.isArray(data?.results) || data.results.length !== expected ||
      !data.results.every(result => typeof result?.flagged === 'boolean')) {
    throw failure('コンテンツを確認できませんでした。時間をおいて再試行してください。', 503);
  }
  if (data.results.some(result => result.flagged)) {
    throw failure('ガイドラインに抵触する可能性があるため送信できませんでした。', 422);
  }
}

async function moderateSubmission(texts, attachment) {
  const images = new Set();
  if (attachment) {
    let url;
    try { url = new URL(attachment); } catch {}
    if (!url || !['https:', 'http:'].includes(url.protocol) || url.username || url.password) {
      throw failure('画像 URL を確認してください。', 400);
    }
    images.add(url.href);
  }
  const chunks = [];
  for (const value of new Set(texts.filter(Boolean))) {
    const text = value.replace(embeddedImage, (match, dmUrl) => {
      images.add(dmUrl || match);
      return ' ';
    }).trim();
    if (/data:image\//i.test(text)) throw failure('画像形式を確認してください。', 400);
    for (let offset = 0; offset < text.length; offset += 3800) {
      chunks.push(text.slice(offset, offset + 4000));
      if (offset + 4000 >= text.length) break;
    }
  }
  if (images.size > 8) throw failure('画像は一度に8枚まで送信できます。', 400);
  if (chunks.length > 32) throw failure('審査できる文字数を超えています。', 400);
  if (!chunks.length && !images.size) return;
  const apiKey = process.env.OPENAI_API_KEY;
  if (!apiKey) throw failure('コンテンツ審査を利用できません。', 503);

  await Promise.all([
    chunks.length && classify(apiKey, chunks, chunks.length),
    images.size && classify(apiKey, Array.from(images, url => ({ type: 'image_url', image_url: { url } })), 1)
  ]);
}

function postRateLimitError(error) {
  if (error?.code !== 'PT429' || error.message !== 'CHANPRO_POST_COOLDOWN') return error;
  const retryAfter = Math.min(600, Math.max(1, Number(error.details) || 600));
  return Object.assign(failure(`連続投稿のため投稿を一時制限しています。あと ${retryAfter} 秒で再投稿できます。`, 429), { retryAfter });
}

async function reservePost(db, userId) {
  const { data, error } = await db.rpc('chanpro_reserve_post', { p_user_id: String(userId) });
  if (error) throw error;
  if (data > 0) throw postRateLimitError({ code: 'PT429', message: 'CHANPRO_POST_COOLDOWN', details: data });
}

let chatKeys;
function getChatKeys() {
  if (chatKeys) return chatKeys;
  const secret = process.env.SESSION_SECRET || process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!secret) throw failure('チャット署名を利用できません。', 503);
  const seed = createHash('sha256').update('chanpro/chat-broadcast/v1\0').update(secret).digest();
  const prefix = Buffer.from('302e020100300506032b657004220420', 'hex');
  const privateKey = createPrivateKey({ key: Buffer.concat([prefix, seed]), format: 'der', type: 'pkcs8' });
  const publicKey = createPublicKey(privateKey).export({ format: 'der', type: 'spki' }).toString('base64');
  chatKeys = { privateKey, publicKey };
  return chatKeys;
}

function moderatedBroadcast(roomName, message) {
  const payload = JSON.stringify([roomName, message]);
  return { payload, signature: sign(null, Buffer.from(payload), getChatKeys().privateKey).toString('base64') };
}

module.exports = { moderateSubmission, reservePost, moderatedBroadcast, getChatKeys };
