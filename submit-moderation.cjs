'use strict';

const { createHash, createPrivateKey, createPublicKey, sign } = require('node:crypto');
const { gifSamples } = require('./gif-samples.cjs');
const { imageMime } = require('./image-uploads.cjs');
const embeddedImage = /\[DM_IMAGE\](https?:\/\/[^\s\[]+)\[\/DM_IMAGE\]|data:image\/(?:jpeg|png|webp|gif);base64,[a-z0-9+/=]+|https:\/\/(?:i\.ibb\.co|i\.imgbb\.com)\/[^\s<>"'\]]+|https?:\/\/[^\s<>"'\]]+?\.(?:jpe?g|png|webp|gif|bmp)(?:[?#][^\s<>"'\]]*)?(?=$|[\s<>"'\]])/gi;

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

function supportedImageHost(url) {
  return url.protocol === 'https:' && !url.port && !url.username && !url.password &&
    (['i.ibb.co', 'i.imgbb.com', 'gifyu.com', 'media.tenor.com', 'i.giphy.com'].includes(url.hostname) ||
      /^(?:s[0-9]+\.gifyu\.com|media[0-9]*\.giphy\.com)$/.test(url.hostname));
}

async function fetchModerationImage(url) {
  const signal = AbortSignal.timeout(8000);
  for (let redirects = 0; redirects <= 3; redirects++) {
    if (!supportedImageHost(url)) throw failure('審査対象外の配信元です', 400);
    const response = await fetch(url, {
      redirect: 'manual', signal, headers: { Accept: 'image/gif,image/png,image/jpeg,image/webp' }
    });
    if (![301, 302, 303, 307, 308].includes(response.status)) return response;
    const location = response.headers.get('location');
    await response.body?.cancel();
    if (!location) break;
    url = new URL(location, url);
  }
  throw failure('審査用の画像を取得できませんでした', 503);
}

async function moderationImageInputs(source) {
  let data;
  if (/^data:image\/gif;base64,/i.test(source)) {
    data = Buffer.from(source.split(',')[1], 'base64');
  } else {
    const url = new URL(source);
    const gifPath = /\.gif$/i.test(url.pathname);
    if (!supportedImageHost(url)) {
      if (gifPath) throw failure('審査対象外の配信元です', 400);
      return [source];
    }
    let response;
    try { response = await fetchModerationImage(url); }
    catch (error) {
      if (error.status) throw error;
      throw failure('審査用の画像を取得できませんでした', 503);
    }
    if (response.status === 404 || response.status === 410) throw failure('画像が見つかりませんでした', 400);
    if (!response.ok || !response.body) throw failure('審査用の画像を取得できませんでした', 503);
    const reader = response.body.getReader();
    const chunks = [];
    let size = 0;
    try {
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        size += value.length;
        if (size > 4 * 1024 * 1024) {
          await reader.cancel();
          throw failure('GIFが審査サイズの上限を超えています', 400);
        }
        chunks.push(value);
      }
    } finally { reader.releaseLock(); }
    data = Buffer.concat(chunks);
    const mime = imageMime(data);
    if (mime !== 'image/gif') {
      if (gifPath || !mime) throw failure('画像データを読み取れませんでした', 400);
      return ['data:' + mime + ';base64,' + data.toString('base64')];
    }
  }
  try {
    if (!/^GIF8[79]a$/.test(data.toString('ascii', 0, 6))) throw failure('GIFのフレームを読み取れませんでした', 400);
    return gifSamples(data);
  } catch (error) {
    if (error.status) throw error;
    if (error.code === 'INVALID_GIF') throw failure('GIFのフレームを読み取れませんでした', 400);
    console.warn('GIF processing failed:', error.message);
    throw failure('GIFの審査を一時的に利用できません', 503);
  }
}

async function moderateImages(apiKey, images) {
  const results = await Promise.allSettled(Array.from(images, async source => {
    const samples = await moderationImageInputs(source);
    await requireModerationResults(samples.map(url =>
      classify(apiKey, [{ type: 'image_url', image_url: { url } }], 1)));
  }));
  checkModerationResults(results);
}

async function requireModerationResults(checks) {
  checkModerationResults(await Promise.allSettled(checks));
}

function checkModerationResults(results) {
  const failures = results.filter(result => result.status === 'rejected');
  const rejected = failures.find(result => result.reason?.status === 422) ||
    failures.find(result => result.reason?.status !== 400) || failures[0];
  if (rejected) throw rejected.reason;
}

function submissionInputs(texts, attachment, additionalImages = []) {
  const images = new Set();
  for (const url of additionalImages) {
    if (url) images.add(url);
  }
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
  return { chunks, images };
}

function moderationKey() {
  const apiKey = process.env.OPENAI_API_KEY;
  if (!apiKey) throw failure('コンテンツ審査を利用できません。', 503);

  return apiKey;
}

async function moderateSubmission(texts, attachment) {
  const { chunks, images } = submissionInputs(texts, attachment);
  if (!chunks.length && !images.size) return;
  const apiKey = moderationKey();
  await requireModerationResults([
    chunks.length && classify(apiKey, chunks, chunks.length),
    images.size && moderateImages(apiKey, images)
  ]);
}

function postRateLimitError(error) {
  if (error?.code !== 'PT429' || error.message !== 'CHANPRO_POST_COOLDOWN') return error;
  const retryAfter = Math.min(600, Math.max(1, Number(error.details) || 600));
  return Object.assign(failure(`連続投稿のため投稿を一時制限しています。あと ${retryAfter} 秒で再投稿できます。`, 429), { retryAfter });
}

const fallbackCooldownSql = `INSERT INTO post_cooldown_fallback (user_id, last_post_at, blocked_until)
  VALUES (?1, ?2, 0)
  ON CONFLICT(user_id) DO UPDATE SET
    blocked_until = CASE
      WHEN blocked_until > ?2 THEN blocked_until
      WHEN last_post_at > ?2 - 10000 THEN last_post_at + 10000
      ELSE 0 END,
    last_post_at = CASE
      WHEN blocked_until > ?2 OR last_post_at > ?2 - 10000 THEN last_post_at
      ELSE ?2 END
  RETURNING blocked_until`;

async function reserveWorkerPost(d1, userId) {
  const now = Date.now();
  const reserve = () => d1.prepare(fallbackCooldownSql).bind(String(userId), now).first();
  let row;
  try {
    row = await reserve();
  } catch (error) {
    if (!String(error?.message).includes('no such table: post_cooldown_fallback')) throw error;
    await d1.prepare(`CREATE TABLE IF NOT EXISTS post_cooldown_fallback (
      user_id TEXT PRIMARY KEY, last_post_at INTEGER NOT NULL, blocked_until INTEGER NOT NULL
    )`).run();
    row = await reserve();
  }
  return Math.max(0, Math.ceil((row.blocked_until - now) / 1000));
}

async function reservePost(db, userId, fallbackD1) {
  const { data, error } = await db.rpc('chanpro_reserve_post', { p_user_id: String(userId) });
  let seconds = data;
  if (error) {
    if (error.code !== 'PGRST202' || !String(error.message).includes('chanpro_reserve_post')) throw error;
    if (!fallbackD1) throw failure('投稿制限のデータベース設定を更新してください。', 503);
    seconds = await reserveWorkerPost(fallbackD1, userId);
  }
  if (seconds > 0) throw postRateLimitError({ code: 'PT429', message: 'CHANPRO_POST_COOLDOWN', details: seconds });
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

async function moderateUpload(mime,base64){
  const key=moderationKey();
  const url='data:'+mime+';base64,'+base64;
  if(mime==='image/gif')return moderateImages(key,[url]);
  await classify(key,[{type:'image_url',image_url:{url}}],1);
}
module.exports = { moderateUpload, moderateSubmission, reservePost, moderatedBroadcast, getChatKeys };
