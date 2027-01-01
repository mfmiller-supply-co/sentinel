DROP INDEX IF EXISTS idx_ai_chat_messages_session_pinned;
ALTER TABLE ai_chat_messages DROP COLUMN pinned;
DROP INDEX IF EXISTS idx_ai_routines_actor_updated;
DROP TABLE IF EXISTS ai_routines;
