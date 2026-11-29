CREATE TABLE ai_conversations (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id TEXT NOT NULL,
  title TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  creation_token TEXT UNIQUE,
  UNIQUE (id, user_id)
);

CREATE INDEX ai_conversations_by_user
  ON ai_conversations (user_id, updated_at DESC, id DESC);

CREATE TABLE ai_messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  conversation_id INTEGER NOT NULL,
  user_id TEXT NOT NULL,
  role TEXT NOT NULL,
  message_type TEXT NOT NULL,
  content TEXT NOT NULL,
  image_url TEXT,
  image_urls TEXT,
  created_at TEXT NOT NULL,
  FOREIGN KEY (conversation_id, user_id)
    REFERENCES ai_conversations (id, user_id) ON DELETE CASCADE
);

CREATE INDEX ai_messages_by_conversation
  ON ai_messages (conversation_id, user_id, id DESC);

CREATE TRIGGER ai_conversations_touch
AFTER INSERT ON ai_messages
WHEN NEW.role = 'assistant'
BEGIN
  UPDATE ai_conversations SET updated_at = max(updated_at, NEW.created_at)
    WHERE id = NEW.conversation_id AND user_id = NEW.user_id;
END;

CREATE TABLE ai_user_settings (
  user_id TEXT PRIMARY KEY,
  system_prompt TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE ai_ip_limits (
  ip_key TEXT NOT NULL,
  action TEXT NOT NULL,
  window_start INTEGER NOT NULL,
  request_count INTEGER NOT NULL,
  PRIMARY KEY (ip_key, action)
);
