-- A conversation belongs to the console user who started it, and can carry a title.
-- Both are nullable: threads made before accounts existed have neither. user_id is a plain
-- column, not a foreign key: tenant tables never depend on a platform table, and the API
-- checks the owner before it writes.

ALTER TABLE conversations
  ADD COLUMN user_id uuid,
  ADD COLUMN title   text;

CREATE INDEX conversations_user_idx ON conversations (tenant_id, user_id);
