-- F1: conversations, items, runs, steps.
-- Every table carries tenant_id NOT NULL and uses composite keys (tenant_id, ...) so unique and
-- foreign-key checks cannot reveal another tenant's rows. Row-level security is added in F2, in
-- the migration that turns it on for every tenant table at once (data-model.md section 2).
-- Forward-only: never edit this file after it ships, add a new one.

CREATE TABLE conversations (
  tenant_id       uuid        NOT NULL,
  id              uuid        NOT NULL,
  bot_version_id  uuid        NOT NULL,
  status          text        NOT NULL CHECK (status IN ('bot', 'human', 'resolved', 'snoozed')),
  created_at      timestamptz NOT NULL,
  PRIMARY KEY (tenant_id, id)
);

-- Append-only log. `key` makes an append idempotent; `sequence` is the position in the log.
CREATE TABLE items (
  tenant_id        uuid        NOT NULL,
  id               uuid        NOT NULL,
  conversation_id  uuid        NOT NULL,
  run_id           uuid,
  sequence         integer     NOT NULL,
  key              text        NOT NULL,
  type             text        NOT NULL CHECK (type IN (
                     'user_message', 'assistant_message', 'tool_call',
                     'tool_result', 'reasoning', 'system_event')),
  body             jsonb       NOT NULL,
  created_at       timestamptz NOT NULL,
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, conversation_id, sequence),
  UNIQUE (tenant_id, conversation_id, key),
  FOREIGN KEY (tenant_id, conversation_id) REFERENCES conversations (tenant_id, id)
);

CREATE TABLE runs (
  tenant_id         uuid        NOT NULL,
  id                uuid        NOT NULL,
  conversation_id   uuid        NOT NULL,
  bot_version_id    uuid        NOT NULL,
  status            text        NOT NULL CHECK (status IN (
                      'queued', 'in_progress', 'requires_action',
                      'completed', 'failed', 'cancelled')),
  trigger_item_id   uuid        NOT NULL,
  cancel_requested  boolean     NOT NULL DEFAULT false,
  created_at        timestamptz NOT NULL,
  started_at        timestamptz,
  finished_at       timestamptz,
  error             jsonb,
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, conversation_id) REFERENCES conversations (tenant_id, id)
);
CREATE INDEX runs_conversation_idx ON runs (tenant_id, conversation_id);

-- Written BEFORE the tool calls it lists are executed (persist, then act).
CREATE TABLE steps (
  tenant_id      uuid        NOT NULL,
  run_id         uuid        NOT NULL,
  index          integer     NOT NULL,
  status         text        NOT NULL CHECK (status IN ('acting', 'completed')),
  text           text        NOT NULL,
  tool_calls     jsonb       NOT NULL,
  finish_reason  text        NOT NULL,
  usage          jsonb       NOT NULL,
  created_at     timestamptz NOT NULL,
  PRIMARY KEY (tenant_id, run_id, index),
  FOREIGN KEY (tenant_id, run_id) REFERENCES runs (tenant_id, id)
);

-- Grants for the runtime role, when the init script created it. Items get no UPDATE or DELETE:
-- the log is append-only.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'chatbot_app') THEN
    GRANT SELECT, INSERT, UPDATE ON conversations, runs, steps TO chatbot_app;
    GRANT SELECT, INSERT ON items TO chatbot_app;
  END IF;
END
$$;
