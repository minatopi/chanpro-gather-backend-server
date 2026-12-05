CREATE TABLE IF NOT EXISTS feature_status (
  feature TEXT PRIMARY KEY,
  observed_at INTEGER NOT NULL,
  duration INTEGER NOT NULL,
  failed INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS status_history (
  sampled_at INTEGER PRIMARY KEY,
  running INTEGER NOT NULL,
  total INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS sticker_url_aliases (
  url TEXT PRIMARY KEY,
  sticker_id TEXT NOT NULL
);
