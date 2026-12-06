CREATE TABLE IF NOT EXISTS feature_response_minutes (
  feature TEXT NOT NULL,
  minute INTEGER NOT NULL,
  requests INTEGER NOT NULL,
  duration_sum INTEGER NOT NULL,
  PRIMARY KEY (feature, minute)
);
CREATE INDEX IF NOT EXISTS feature_response_minutes_time ON feature_response_minutes(minute);

CREATE TABLE IF NOT EXISTS feature_error_minutes (
  feature TEXT NOT NULL,
  minute INTEGER NOT NULL,
  http_status INTEGER NOT NULL,
  occurrences INTEGER NOT NULL,
  PRIMARY KEY (feature, minute, http_status)
);
CREATE INDEX IF NOT EXISTS feature_error_minutes_time ON feature_error_minutes(minute);

CREATE TABLE IF NOT EXISTS feature_state_current (
  feature TEXT PRIMARY KEY,
  state TEXT NOT NULL,
  changed_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS feature_state_events (
  feature TEXT NOT NULL,
  changed_at INTEGER NOT NULL,
  state TEXT NOT NULL,
  PRIMARY KEY (feature, changed_at)
);
CREATE INDEX IF NOT EXISTS feature_state_events_time ON feature_state_events(changed_at);
