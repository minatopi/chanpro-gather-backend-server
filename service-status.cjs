const { readAppSettings } = require('./read-cache.cjs');
const week = 7 * 86400000;

async function record(cache, feature, at, duration, failed) {
  if (!cache || !feature) return;
  await cache.prepare(`INSERT INTO feature_status VALUES (?, ?, ?, ?)
    ON CONFLICT(feature) DO UPDATE SET observed_at = excluded.observed_at,
      duration = excluded.duration, failed = excluded.failed
    WHERE excluded.observed_at >= feature_status.observed_at`)
    .bind(feature, at, duration, Number(failed)).run();
}

async function current(cache, db, features, now = Date.now()) {
  const [settings, logs] = await Promise.all([
    readAppSettings(cache, db),
    cache.prepare('SELECT * FROM feature_status WHERE observed_at >= ?').bind(now - week).all()
  ]);
  const flags = new Map(settings.map(row => [row.key, row.value]));
  const latest = new Map(logs.results.map(row => [row.feature, row]));
  return features.map(([id, label, , flag = 'feature_' + id]) => {
    const log = latest.get(id);
    const stopped = flags.get('server_enabled') === false || flags.get(flag) === false;
    return {
      id, label, state: stopped ? 'stopped' : log?.failed ? 'error' : 'running',
      duration: log?.duration ?? null, observedAt: log?.observed_at ?? null
    };
  });
}

async function snapshot(cache, db, features, scheduledTime) {
  const rows = await current(cache, db, features);
  const sampledAt = Math.floor(scheduledTime / 60000) * 60000;
  await cache.batch([
    cache.prepare('INSERT OR IGNORE INTO status_history VALUES (?, ?, ?)')
      .bind(sampledAt, rows.filter(row => row.state === 'running').length, rows.length),
    cache.prepare('DELETE FROM status_history WHERE sampled_at < ?').bind(sampledAt - week),
    cache.prepare('DELETE FROM feature_status WHERE observed_at < ?').bind(sampledAt - week)
  ]);
}

async function report(cache, db, features) {
  const now = Date.now();
  const hour = 3600000;
  const end = Math.floor(now / hour) * hour;
  const hours = 7 * 24;
  const start = end - (hours - 1) * hour;
  const [rows, samples] = await Promise.all([
    current(cache, db, features, now),
    cache.prepare(`SELECT sampled_at / 3600000 AS bucket, SUM(running) AS running, SUM(total) AS total
      FROM status_history WHERE sampled_at BETWEEN ? AND ? GROUP BY bucket`).bind(start, now).all()
  ]);
  const buckets = new Map(samples.results.map(row => [row.bucket, row]));
  return {
    updatedAt: now,
    features: rows,
    history: Array.from({ length: hours }, (_, i) => {
      const at = start + i * hour;
      const sample = buckets.get(at / hour);
      return { at, running: sample?.running ?? 0, total: sample?.total ?? 0, ratio: sample?.total ? sample.running / sample.total : 1 };
    })
  };
}

module.exports = { record, snapshot, report };
