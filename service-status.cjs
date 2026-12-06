const { readAppSettings } = require('./read-cache.cjs');
const minute = 60000;
const hour = 60 * minute;
const week = 168 * hour;
const operationStates = ['running', 'maintenance', 'investigating'];
const origin = 'https://api.axiom.co';

function dataset(env) {
  return env.AXIOM_DATASET || 'chanpro';
}

async function post(path, token, body, timeout, orgId) {
  if (!token) throw new Error('Axiom token is not configured');
  const headers = { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' };
  if (orgId) headers['X-Axiom-Org-Id'] = orgId;
  const response = await fetch(origin + path, {
    method: 'POST', headers, body: JSON.stringify(body), signal: AbortSignal.timeout(timeout)
  });
  if (!response.ok) throw new Error('Axiom status API returned HTTP ' + response.status);
  return response.json();
}

async function ingest(env, type, at, fields) {
  const result = await post('/v1/datasets/' + encodeURIComponent(dataset(env)) + '/ingest',
    env.AXIOM_TOKEN, [{ _time: new Date(at).toISOString(), source: 'gather-status', type, ...fields }], 2000);
  if (result.failed || result.ingested === 0) throw new Error('Axiom rejected a status event');
}

async function record(env, feature, at, duration, status) {
  if (!feature) return;
  await ingest(env, 'status_request', at, { status_feature: feature, ms: duration, status });
}

async function query(env, type, pipeline, start, end, cursor) {
  const apl = '[' + JSON.stringify(dataset(env)) + '] | where column_ifexists("source", "") == "gather-status" and column_ifexists("type", "") == '
    + JSON.stringify(type) + ' | ' + pipeline;
  const data = await post('/v1/datasets/_apl?format=tabular', env.AXIOM_QUERY_TOKEN || env.AXIOM_TOKEN,
    { apl, startTime: new Date(start).toISOString(), endTime: new Date(end).toISOString(),
      ...(type === 'status_snapshot' ? { includeCursor: true, cursor } : {}) },
    5500, env.AXIOM_ORG_ID);
  if (data.status?.isPartial || (data.status?.warnings?.length && !data.tables?.length)) {
    throw new Error('Axiom returned incomplete status data');
  }
  return {
    cursor: data.status?.maxCursor,
    rows: (data.tables || []).flatMap(({ fields, columns }) =>
      (columns[0] || []).map((_, i) => Object.fromEntries(fields.map(({ name }, j) => [name, columns[j][i]]))))
  };
}

const requests = (env, pipeline, start, end) => query(env, 'status_request',
  'extend feature = tostring(column_ifexists("status_feature", "")), '
  + 'duration = tolong(column_ifexists("ms", 0)), httpStatus = tolong(column_ifexists("status", 0)) | '
  + pipeline, start, end);

const latest = (env, now) => requests(env,
  'summarize arg_max(_time, duration, httpStatus) by feature', now - week, now);

async function snapshot(env, cache, db, features, scheduledTime) {
  const [settings, logs] = await Promise.all([readAppSettings(cache, db), latest(env, scheduledTime)]);
  const flags = new Map(settings.map(row => [row.key, row.value]));
  const lastRequest = new Map(logs.rows.map(row => [row.feature, row]));
  const states = Object.fromEntries(features.map(([id, , actions, flag = 'feature_' + id]) => {
    const mode = flags.get('status_mode_' + id);
    const stopped = flags.get('server_enabled') === false || flags.get(flag) === false ||
      (actions.length > 0 && actions.every(action => flags.get('feature_action_' +
        (id.startsWith('ai_') ? 'ai_' : '') + action.replaceAll('-', '_')) === false));
    const state = mode === 'maintenance' ? mode : stopped ? 'stopped'
      : mode === 'investigating' ? mode : lastRequest.get(id)?.httpStatus >= 500 ? 'error' : 'running';
    return [id, state];
  }));
  await ingest(env, 'status_snapshot', Math.floor(scheduledTime / minute) * minute,
    { status_states: JSON.stringify(states) });
}

async function snapshots(env, start, end) {
  const rows = [];
  let cursor;
  for (;;) {
    const page = await query(env, 'status_snapshot',
      'project _time, states = tostring(column_ifexists("status_states", "")) | sort by _time asc | limit 5000',
      start, end, cursor);
    rows.push(...page.rows);
    if (page.rows.length < 5000) return rows;
    if (!page.cursor || page.cursor === cursor) throw new Error('Axiom status pagination failed');
    cursor = page.cursor;
  }
}

async function report(env, features, hours = 168) {
  const now = Date.now();
  const start = Math.floor(now / hour) * hour - (hours - 1) * hour;
  const since = now - hours * hour;
  const [logs, stats, errors, samples] = await Promise.all([
    latest(env, now),
    requests(env, 'summarize requests = count(), averageDuration = avg(duration) by feature', since, now),
    requests(env, 'where httpStatus >= 500 | summarize occurrences = count() by feature, bucket = bin(_time, 1h), httpStatus', since, now),
    snapshots(env, since - hour, now)
  ]);
  const ids = new Set(features.map(([id]) => id));
  const current = new Map();
  const buckets = new Map();
  const events = errors.rows.filter(row => ids.has(row.feature)).map(row => ({
    feature: row.feature, at: Date.parse(row.bucket), state: 'error', httpStatus: row.httpStatus, count: row.occurrences
  }));
  const byTime = new Map(samples.map(row => [Date.parse(row._time), JSON.parse(row.states)]));
  for (const [at, states] of byTime) {
    const bucket = Math.floor(at / hour) * hour;
    const sample = buckets.get(bucket) || { running: 0, total: 0 };
    for (const [feature, state] of Object.entries(states)) {
      if (!ids.has(feature)) continue;
      const previous = current.get(feature);
      if (at >= since && state !== 'error' && state !== previous && (previous || state !== 'running')) {
        events.push({ feature, at, state });
      }
      current.set(feature, state);
      sample.total++;
      if (state === 'running') sample.running++;
    }
    buckets.set(bucket, sample);
  }
  const byFeature = new Map(stats.rows.map(row => [row.feature, row]));
  const lastRequest = new Map(logs.rows.map(row => [row.feature, row]));
  return {
    updatedAt: now,
    hours,
    features: features.map(([id, label]) => {
      const stat = byFeature.get(id);
      const log = lastRequest.get(id);
      const mode = current.get(id);
      const state = ['maintenance', 'investigating', 'stopped'].includes(mode)
        ? mode : log?.httpStatus >= 500 ? 'error' : mode ? 'running' : 'unknown';
      return { id, label, state, duration: log?.duration ?? null, observedAt: log ? Date.parse(log._time) : null,
        requests: stat?.requests ?? 0, averageDuration: stat ? Math.round(stat.averageDuration) : null };
    }),
    events: events.sort((a, b) => b.at - a.at),
    history: Array.from({ length: hours }, (_, i) => {
      const at = start + i * hour;
      const { running = 0, total = 0 } = buckets.get(at) || {};
      return { at, running, total, ratio: total ? running / total : null };
    })
  };
}

module.exports = { record, snapshot, report, operationStates };
