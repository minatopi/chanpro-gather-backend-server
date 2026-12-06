const hour = 3600000;
const week = 168 * hour;
const operationStates = ['running', 'maintenance', 'investigating'];

const operationTypes = {
  server_blocked: 'maintenance',
  feature_blocked: 'stopped',
  login_blocked: 'stopped',
  register_blocked: 'stopped',
  maintenance: 'maintenance',
  maintenance_started: 'maintenance',
  investigating: 'investigating',
  investigation_started: 'investigating',
  maintenance_ended: 'running',
  investigation_ended: 'running'
};

const field = name => 'column_ifexists(' + JSON.stringify(name) + ', "")';
const list = values => values.map(value => JSON.stringify(value)).join(', ');

async function query(env, pipeline, start, end) {
  const token = env.AXIOM_QUERY_TOKEN || env.AXIOM_TOKEN;
  if (!token) throw new Error('Axiom query token is not configured');
  const headers = { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' };
  if (env.AXIOM_ORG_ID) headers['X-Axiom-Org-Id'] = env.AXIOM_ORG_ID;
  const apl = '[' + JSON.stringify(env.AXIOM_DATASET || 'chanpro') + '] | ' + pipeline;
  const response = await fetch('https://api.axiom.co/v1/datasets/_apl?format=tabular', {
    method: 'POST', headers, signal: AbortSignal.timeout(5500),
    body: JSON.stringify({ apl, startTime: new Date(start).toISOString(), endTime: new Date(end).toISOString() })
  });
  if (!response.ok) throw new Error('Axiom status API returned HTTP ' + response.status);
  const data = await response.json();
  if (data.status?.isPartial) throw new Error('Axiom returned incomplete status data');
  return (data.tables || []).flatMap(({ fields, columns }) =>
    (columns[0] || []).map((_, i) => Object.fromEntries(fields.map(({ name }, j) => [name, columns[j][i]]))));
}

function requestPipeline(features) {
  const cases = features.filter(([, , actions]) => actions.length)
    .map(([id, , actions]) => {
      const source = id.startsWith('ai_') ? 'chanpro-ai-api' : 'gather-api';
      const scope = id === 'admin_login' ? ' and loginScope == "admin"'
        : id === 'login' ? ' and loginScope != "admin"' : '';
      return 'source == "' + source + '" and action in (' + list(actions) + ')' + scope + ', ' + JSON.stringify(id);
    });
  return 'extend source = tostring(' + field('source') + '), type = tostring(' + field('type') + '), '
    + 'action = tostring(' + field('action') + '), loginScope = tostring(' + field('login_scope') + ') | '
    + 'where (source == "gather-api" and type in ("access", "api_error")) or '
    + '(source == "chanpro-ai-api" and type in ("ai_api", "ai_image_upload")) | '
    + 'extend feature = case(' + [...cases, '""'].join(', ') + '), '
    + 'duration = coalesce(tolong(' + field('latency_ms') + '), tolong(' + field('ms') + ')), '
    + 'httpStatus = coalesce(tolong(' + field('http_status') + '), tolong(' + field('status') + ')) | '
    // Access and API error events can describe the same request. Count errors only from api_error.
    + 'where feature != "" and (type != "access" or httpStatus < 400)';
}

async function report(env, features, hours = 168, settings = new Map()) {
  const now = Date.now();
  const since = now - hours * hour;
  const start = Math.floor(now / hour) * hour - (hours - 1) * hour;
  const requests = requestPipeline(features);
  const results = await Promise.allSettled([
    query(env, requests + ' | summarize arg_max(_time, duration, httpStatus) by feature', now - week, now),
    query(env, requests + ' | summarize requests = countif(isnotnull(duration)), durationSum = sum(duration), '
      + 'occurrences = count() by feature, bucket = bin(_time, 1h), httpStatus', since, now),
    query(env, 'extend type = tostring(' + field('type') + ') | where type in (' + list(Object.keys(operationTypes)) + ') | '
      + 'extend feature = tostring(' + field('feature') + '), action = tostring(' + field('action') + '), '
      + 'reason = tostring(' + field('reason') + '), source = tostring(' + field('source') + ') | '
      + 'summarize observedAt = max(_time) by type, feature, action, reason, source, bucket = bin(_time, 1h)', now - week, now)
  ]);
  const [latest, metrics, operations] = results.map(result => result.status === 'fulfilled' ? result.value : []);
  const metricsAvailable = results.every(result => result.status === 'fulfilled');

  const byFeature = new Map(latest.map(row => [row.feature, row]));
  const totals = new Map();
  const buckets = new Map();
  const events = [];
  for (const { feature, bucket, httpStatus, requests, durationSum, occurrences } of metrics) {
    const at = Date.parse(bucket);
    const stat = totals.get(feature) || { requests: 0, durationSum: 0 };
    stat.requests += requests;
    stat.durationSum += durationSum || 0;
    totals.set(feature, stat);
    if (httpStatus >= 400) events.push({ feature, at, state: 'error', httpStatus, count: occurrences });
    if (httpStatus < 400 || httpStatus >= 500) {
      const sample = buckets.get(at) || { running: 0, total: 0 };
      sample.total += occurrences;
      if (httpStatus < 400) sample.running += occurrences;
      buckets.set(at, sample);
    }
  }

  const modes = new Map();
  for (const row of operations) {
    const action = row.action.replace(/^ai:/, '');
    const state = operationTypes[row.type];
    const at = Date.parse(row.observedAt);
    const targets = features.filter(([id, , actions]) => {
      if (row.type === 'server_blocked') return true;
      if (row.feature) return row.feature === id;
      if (row.type === 'register_blocked') return id === 'register';
      if (row.type === 'login_blocked') return id === (row.reason === 'admin_login_disabled' ? 'admin_login' : 'login');
      return actions.includes(action) && id.startsWith('ai_') === (row.source === 'chanpro-ai-api');
    });
    for (const [feature] of targets) {
      if (!modes.has(feature) || modes.get(feature).at < at) modes.set(feature, { state, at });
      if (at >= since) events.push({ feature, at, state });
    }
  }

  return {
    updatedAt: now,
    hours,
    metricsAvailable,
    features: features.map(([id, label, , key = 'feature_' + id]) => {
      const log = byFeature.get(id);
      const observedAt = log ? Date.parse(log._time) : null;
      const stat = totals.get(id);
      const mode = modes.get(id);
      const enabled = settings.get('server_enabled') !== false && settings.get(key) !== false;
      const state = !enabled ? 'stopped' : mode && (mode.at >= (observedAt ?? 0) || (mode.state !== 'running' && log?.httpStatus >= 400))
        ? mode.state : log?.httpStatus >= 500 ? 'error' : log?.httpStatus < 400 ? 'running' : 'unknown';
      return { id, label, state, enabled, duration: log?.duration ?? null, observedAt,
        requests: stat?.requests ?? 0, averageDuration: stat?.requests ? Math.round(stat.durationSum / stat.requests) : null };
    }),
    events: events.sort((a, b) => b.at - a.at),
    history: Array.from({ length: hours }, (_, i) => {
      const at = start + i * hour;
      const { running = 0, total = 0 } = buckets.get(at) || {};
      return { at, running, total, ratio: total ? running / total : null };
    })
  };
}

module.exports = { report, operationStates };
