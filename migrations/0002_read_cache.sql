CREATE TABLE IF NOT EXISTS read_cache (
  key TEXT PRIMARY KEY,
  payload TEXT,
  observed_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS read_cache_expiry ON read_cache (expires_at);
