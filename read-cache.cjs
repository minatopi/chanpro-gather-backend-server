'use strict';

async function readThrough(cache, key, ttl, load) {
  if (!cache) return load();
  const startedAt = Date.now();
  try {
    const row = await cache.withSession('first-unconstrained')
      .prepare('SELECT payload FROM read_cache WHERE key = ? AND expires_at > ? AND payload IS NOT NULL')
      .bind(key, startedAt).first();
    if (row) return JSON.parse(row.payload);
  } catch (error) {
    console.warn('D1 cache read failed:', error?.message || error);
  }
  const value = await load();
  try {
    await cache.prepare(`INSERT INTO read_cache (key, payload, observed_at, expires_at) VALUES (?, ?, ?, ?)
      ON CONFLICT(key) DO UPDATE SET payload = excluded.payload,
        observed_at = excluded.observed_at, expires_at = excluded.expires_at
      WHERE excluded.observed_at > read_cache.observed_at`)
      .bind(key, JSON.stringify(value), startedAt, startedAt + ttl).run();
  } catch (error) {
    console.warn('D1 cache write failed:', error?.message || error);
  }
  return value;
}

async function invalidate(cache, key) {
  if (!cache) return;
  const now = Date.now();
  try {
    await cache.prepare(`INSERT INTO read_cache (key, payload, observed_at, expires_at) VALUES (?, NULL, ?, ?)
      ON CONFLICT(key) DO UPDATE SET payload = NULL,
        observed_at = excluded.observed_at, expires_at = excluded.expires_at`)
      .bind(key, now, now + 60000).run();
  } catch (error) {
    console.warn('D1 cache invalidation failed:', error?.message || error);
  }
}

function readAppSettings(cache, db) {
  return readThrough(cache, 'supabase:app-settings', 5000, async () => {
    const { data, error } = await db.from('app_settings').select('key,value')
      .abortSignal(AbortSignal.timeout(2500));
    if (error) throw error;
    return data || [];
  });
}

module.exports = { readThrough, invalidate, readAppSettings };
