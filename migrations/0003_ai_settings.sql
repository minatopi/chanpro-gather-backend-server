CREATE TABLE ai_settings (
  user_id TEXT PRIMARY KEY,
  system_prompt TEXT NOT NULL,
  revision INTEGER NOT NULL DEFAULT 0,
  backup_pending INTEGER NOT NULL DEFAULT 0,
  last_attempt INTEGER NOT NULL DEFAULT 0
);

CREATE INDEX ai_settings_backup_queue ON ai_settings (last_attempt, user_id)
  WHERE backup_pending = 1;
