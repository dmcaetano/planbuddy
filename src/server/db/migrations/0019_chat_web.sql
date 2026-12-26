ALTER TABLE chat_messages ADD COLUMN IF NOT EXISTS sources JSONB;
ALTER TABLE chat_messages ADD COLUMN IF NOT EXISTS web_influenced BOOLEAN NOT NULL DEFAULT false;
CREATE TABLE IF NOT EXISTS chat_web_quota (user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, day DATE NOT NULL, count INTEGER NOT NULL, PRIMARY KEY (user_id, day));
CREATE TABLE IF NOT EXISTS chat_action_proposals (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  source_message_id TEXT NOT NULL REFERENCES chat_messages(id) ON DELETE CASCADE,
  actions JSONB NOT NULL,
  claimed_at TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS chat_action_proposals_message_idx ON chat_action_proposals (source_message_id);
