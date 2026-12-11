-- Activity log: what happens to each person talking to a company's assistant. An event holds
-- facts and references (`item_id`), never the text a person wrote: the text is read from `items`.
-- Same shape as the other tenant tables (tenant_id first, composite keys); row-level security is
-- turned on for every tenant table together in F2.
-- No foreign keys to conversations or runs: a conversation can be deleted and its history stays.
-- Append-only: the runtime role gets no UPDATE or DELETE. `key` makes an append idempotent
-- (a run job may execute twice).
CREATE TABLE client_events (
  tenant_id        uuid        NOT NULL,
  id               uuid        NOT NULL,
  key              text        NOT NULL,
  at               timestamptz NOT NULL,
  kind             text        NOT NULL CHECK (kind IN (
                     'message.received', 'run.completed', 'run.failed', 'run.cancelled',
                     'run.requires_action', 'skill.failed', 'stream.disconnected')),
  severity         text        NOT NULL CHECK (severity IN ('info', 'warn', 'error')),
  conversation_id  uuid,
  run_id           uuid,
  end_user_id      text,
  item_id          uuid,
  code             text,
  detail           jsonb,
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, key)
);
CREATE INDEX client_events_tenant_at_idx ON client_events (tenant_id, at DESC);
CREATE INDEX client_events_end_user_idx ON client_events (tenant_id, end_user_id, at DESC);
CREATE INDEX client_events_conversation_idx ON client_events (tenant_id, conversation_id, at DESC);
-- The platform team's view reads every company, newest first.
CREATE INDEX client_events_at_idx ON client_events (at DESC);

-- Who is talking, as the company knows them (`end_user.id`). Nullable: threads made before this,
-- and the console's own test chat, have none.
ALTER TABLE conversations ADD COLUMN end_user_id text;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'chatbot_app') THEN
    GRANT SELECT, INSERT ON client_events TO chatbot_app;
  END IF;
END
$$;
