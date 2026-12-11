-- A person's decision on one sensitive tool call of a run. The call itself (name and arguments)
-- stays in `steps`; `input_hash` binds the decision to those exact arguments. A decision is made
-- once: only a pending row can change. Same shape as the other tenant tables.
CREATE TABLE approvals (
  tenant_id   uuid        NOT NULL,
  run_id      uuid        NOT NULL,
  call_id     text        NOT NULL,
  skill       text        NOT NULL,
  input_hash  text        NOT NULL,
  status      text        NOT NULL CHECK (status IN ('pending', 'approved', 'rejected')),
  created_at  timestamptz NOT NULL,
  decided_at  timestamptz,
  decided_by  text,
  PRIMARY KEY (tenant_id, run_id, call_id),
  FOREIGN KEY (tenant_id, run_id) REFERENCES runs (tenant_id, id),
  CHECK ((status = 'pending') = (decided_at IS NULL))
);

-- A skill can ask the person to confirm before it runs. A write that acts with the person's own
-- credential must always ask, so that cannot be switched off.
ALTER TABLE skills ADD COLUMN confirm boolean NOT NULL DEFAULT false;
UPDATE skills SET confirm = true WHERE auth = 'user_token' AND access = 'write';
ALTER TABLE skills ADD CONSTRAINT skills_user_write_confirms
  CHECK (NOT (auth = 'user_token' AND access = 'write') OR confirm);
