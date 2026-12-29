'use strict';

const { createHash, randomUUID } = require('node:crypto');

function imageMime(bytes) {
  if (bytes.toString('ascii', 0, 6).match(/^GIF8[79]a$/)) return 'image/gif';
  if (bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) return 'image/png';
  if (bytes.subarray(0, 3).equals(Buffer.from([255, 216, 255]))) return 'image/jpeg';
  if (bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP') return 'image/webp';
  return null;
}

function uploadError(message, status) {
  return Object.assign(new Error(message), { status });
}

async function uploadImage({ cache, apiKey, base64, filename, maxBytes, signal }) {
  const clean = String(base64 || '').replace(/^data:image\/[\w.+-]+;base64,/i, '').replace(/\s/g, '');
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(clean) || clean.replace(/=+$/, '').length % 4 === 1) {
    throw uploadError('画像データが不正です', 400);
  }
  const bytes = Buffer.from(clean, 'base64');
  if (bytes.length > maxBytes) throw uploadError('画像がアップロード上限を超えています', 413);
  const mime = imageMime(bytes);
  if (!mime) throw uploadError('JPEG、PNG、WebP、GIFの画像を選択してください', 400);
  await require('./submit-moderation.cjs').moderateUpload(mime,clean);
  const name = filename.replace(/\.[^.]+$/, '') + '.' + mime.split('/')[1];
  const hash = createHash('sha256').update(bytes).digest('hex');
  const lease = randomUUID();
  const deadline = Date.now() + 25000;
  const read = () => cache.prepare('SELECT url, display_url, delete_url FROM image_uploads WHERE hash = ?').bind(hash).first();
  while (Date.now() < deadline) {
    signal?.throwIfAborted();
    const existing = await read();
    if (existing?.url) {
      return { url: existing.url, displayUrl: existing.display_url, deleteUrl: existing.delete_url, size: bytes.length, reused: true };
    }
    const now = Date.now();
    const claim = await cache.prepare(`INSERT INTO image_uploads (hash, lease, expires_at) VALUES (?, ?, ?)
      ON CONFLICT(hash) DO UPDATE SET lease = excluded.lease, expires_at = excluded.expires_at
      WHERE image_uploads.url IS NULL AND image_uploads.expires_at < ? RETURNING lease`)
      .bind(hash, lease, now + 60000, now).first();
    if (!claim) {
      await new Promise(resolve => setTimeout(resolve, 400));
      continue;
    }
    try {
      if (!apiKey) throw uploadError('画像アップロードを利用できません', 503);
      const timeout = AbortSignal.timeout(20000);
      const form = new URLSearchParams({ image: clean, name });
      const response = await fetch('https://api.imgbb.com/1/upload?key=' + encodeURIComponent(apiKey), {
        method: 'POST', body: form, signal: signal ? AbortSignal.any([signal, timeout]) : timeout
      });
      const result = await response.json().catch(() => null);
      if (!response.ok || !result?.success || !result.data?.url) throw uploadError('画像の保存に失敗しました', 502);
      const url = String(result.data.url);
      const displayUrl = String(result.data.display_url || url);
      const deleteUrl = result.data.delete_url ? String(result.data.delete_url) : null;
      await cache.prepare('UPDATE image_uploads SET url = ?, display_url = ?, delete_url = ? WHERE hash = ? AND lease = ?')
        .bind(url, displayUrl, deleteUrl, hash, lease).run();
      return { url, displayUrl, deleteUrl, size: bytes.length, reused: false };
    } catch (error) {
      await cache.prepare('DELETE FROM image_uploads WHERE hash = ? AND lease = ? AND url IS NULL').bind(hash, lease).run();
      throw error;
    }
  }
  throw uploadError('同じ画像を処理中です。少し待って再試行してください', 503);
}

module.exports = { imageMime, uploadImage };
