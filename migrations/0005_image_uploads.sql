CREATE TABLE IF NOT EXISTS image_uploads (
  hash TEXT PRIMARY KEY,
  lease TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  url TEXT,
  display_url TEXT,
  delete_url TEXT
);
