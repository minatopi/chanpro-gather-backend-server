const { readAppSettings } = require('./read-cache.cjs');
const minute = 60000;
const hour = 60 * minute;
const week = 7 * 24 * hour;
const operationStates = ['running', 'maintenance', 'investigating'];

async function record(cache, feature, at, duration, status) {
  if (!cache || !feature) return;
  const bucket = Math.floor(at / minute) * minute;
  const failed = status >= 500;
  const statements = [
    cache.prepare(`INSERT INTO feature_status VALUES (?, ?, ?, ?)
      ON CONFLICT(feature) DO UPDATE SET observed_at = excluded.observed_at,
        duration = excluded.duration, failed = excluded.failed
      WHERE excluded.observed_at >= feature_status.observed_at`)
      .bind(feature, at, duration, Number(failed)),
    cache.prepare(`INSERT INTO feature_response_minutes VALUES (?, ?, 1, ?)
      ON CONFLICT(feature, minute) DO UPDATE SET requests = requests + 1,
        duration_sum = duration_sum + excluded.duration_sum`).bind(feature, bucket, duration)
  ];
  if (failed) statements.push(cache.prepare(`INSERT INTO feature_error_minutes VALUES (?, ?, ?, 1)
    ON CONFLICT(feature, minute, http_status) DO UPDATE SET occurrences = occurrences + 1`)
    .bind(feature, bucket, status));
  await cache.batch(statements);
}

async function current(cache, db, features, now = Date.now()) {
  const [settings, logs] = await Promise.all([
    readAppSettings(cache, db),
    cache.prepare('SELECT * FROM feature_status WHERE observed_at >= ?').bind(now - week).all()
  ]);
  const flags = new Map(settings.map(row => [row.key, row.value]));
  const latest = new Map(logs.results.map(row => [row.feature, row]));
  return features.map(([id, label, actions, flag = 'feature_' + id]) => {
    const log = latest.get(id);
    const mode = flags.get('status_mode_' + id);
    const stopped = flags.get('server_enabled') === false || flags.get(flag) === false ||
      (actions.length > 0 && actions.every(action => flags.get('feature_action_' +
        (id.startsWith('ai_') ? 'ai_' : '') + action.replaceAll('-', '_')) === false));
    const state = mode === 'maintenance' ? mode : stopped ? 'stopped'
      : mode === 'investigating' ? mode : log?.failed ? 'error' : 'running';
    return { id, label, state, duration: log?.duration ?? null, observedAt: log?.observed_at ?? null };
  });
}

async function snapshot(cache, db, features, scheduledTime) {
  const rows = await current(cache, db, features);
  const sampledAt = Math.floor(scheduledTime / minute) * minute;
  const changes = rows.flatMap(({ id, state }) => [
    cache.prepare(`INSERT OR IGNORE INTO feature_state_events
      SELECT ?, ?, ? WHERE NOT EXISTS (
        SELECT 1 FROM feature_state_current WHERE feature = ? AND (state = ? OR changed_at >= ?)
      ) AND (? <> 'running' OR EXISTS (SELECT 1 FROM feature_state_current WHERE feature = ?))`)
      .bind(id, sampledAt, state, id, state, sampledAt, state, id),
    cache.prepare(`INSERT INTO feature_state_current VALUES (?, ?, ?)
      ON CONFLICT(feature) DO UPDATE SET state = excluded.state, changed_at = excluded.changed_at
      WHERE excluded.state <> feature_state_current.state AND excluded.changed_at > feature_state_current.changed_at`)
      .bind(id, state, sampledAt)
  ]);
  await cache.batch([
    ...changes,
    cache.prepare('INSERT OR IGNORE INTO status_history VALUES (?, ?, ?)')
      .bind(sampledAt, rows.filter(row => row.state === 'running').length, rows.length),
    cache.prepare('DELETE FROM status_history WHERE sampled_at < ?').bind(sampledAt - week),
    cache.prepare('DELETE FROM feature_status WHERE observed_at < ?').bind(sampledAt - week),
    cache.prepare('DELETE FROM feature_response_minutes WHERE minute < ?').bind(sampledAt - week),
    cache.prepare('DELETE FROM feature_error_minutes WHERE minute < ?').bind(sampledAt - week),
    cache.prepare('DELETE FROM feature_state_events WHERE changed_at < ?').bind(sampledAt - week)
  ]);
}

async function report(cache, db, features, hours = 168) {
  const now = Date.now();
  const end = Math.floor(now / hour) * hour;
  const start = end - (hours - 1) * hour;
  const since = Math.floor((now - hours * hour) / minute) * minute;
  const [rows, samples, stats, errors, states] = await Promise.all([
    current(cache, db, features, now),
    cache.prepare(`SELECT sampled_at / 3600000 AS bucket, SUM(running) AS running, SUM(total) AS total
      FROM status_history WHERE sampled_at BETWEEN ? AND ? GROUP BY bucket`).bind(start, now).all(),
    cache.prepare(`SELECT feature, SUM(requests) AS requests, SUM(duration_sum) AS duration
      FROM feature_response_minutes WHERE minute >= ? GROUP BY feature`).bind(since).all(),
    cache.prepare(`SELECT feature, (minute / 3600000) * 3600000 AS bucket, http_status, SUM(occurrences) AS occurrences
      FROM feature_error_minutes WHERE minute >= ? GROUP BY feature, bucket, http_status ORDER BY bucket DESC`).bind(since).all(),
    cache.prepare(`SELECT feature, changed_at, state FROM feature_state_events
      WHERE changed_at >= ? ORDER BY changed_at DESC`).bind(since).all()
  ]);
  const buckets = new Map(samples.results.map(row => [row.bucket, row]));
  const byFeature = new Map(stats.results.map(row => [row.feature, row]));
  return {
    updatedAt: now,
    hours,
    features: rows.map(row => {
      const stat = byFeature.get(row.id);
      return { ...row, requests: stat?.requests ?? 0, averageDuration: stat?.requests ? Math.round(stat.duration / stat.requests) : null };
    }),
    events: [
      ...errors.results.map(row => ({ feature: row.feature, at: row.bucket, state: 'error', httpStatus: row.http_status, count: row.occurrences })),
      ...states.results.filter(row => row.state !== 'error').map(row => ({ feature: row.feature, at: row.changed_at, state: row.state }))
    ].sort((a, b) => b.at - a.at),
    history: Array.from({ length: hours }, (_, i) => {
      const at = start + i * hour;
      const sample = buckets.get(at / hour);
      return { at, running: sample?.running ?? 0, total: sample?.total ?? 0, ratio: sample?.total ? sample.running / sample.total : null };
    })
  };
}

module.exports = { record, snapshot, report, operationStates };
