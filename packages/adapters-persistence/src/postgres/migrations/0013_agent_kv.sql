-- Key-value store behind the Strands agent runtime (optional engine, see AGENT_ENGINE): each end
-- user's conversation snapshots and memory, and what the whole company shares. Values are opaque
-- bytes the SDK writes.
--
-- `owner` is `user:<id>` for one end user and `company` for what the company shares, so an
-- end-user id chosen by a company can never pass for the company itself.
--
-- Row-level security decides who may do what, not the application:
--   read:   the tenant's own rows, plus the company's shared rows
--   write:  only rows whose owner is the acting party (`app.actor`), so a user can never write a
--           `company` row
-- A setting that is not set makes the policies compare with NULL: the query sees nothing.
CREATE TABLE agent_kv (
  tenant_id  text        NOT NULL,
  owner      text        NOT NULL,
  key        text        NOT NULL,
  data       bytea       NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, owner, key)
);

ALTER TABLE agent_kv ENABLE ROW LEVEL SECURITY;
ALTER TABLE agent_kv FORCE ROW LEVEL SECURITY;

CREATE POLICY agent_kv_select ON agent_kv FOR SELECT
  USING (
    tenant_id = current_setting('app.tenant_id', true)
    AND (owner = current_setting('app.actor', true) OR owner = 'company')
  );

CREATE POLICY agent_kv_insert ON agent_kv FOR INSERT
  WITH CHECK (
    tenant_id = current_setting('app.tenant_id', true)
    AND owner = current_setting('app.actor', true)
  );

CREATE POLICY agent_kv_update ON agent_kv FOR UPDATE
  USING (
    tenant_id = current_setting('app.tenant_id', true)
    AND owner = current_setting('app.actor', true)
  )
  WITH CHECK (
    tenant_id = current_setting('app.tenant_id', true)
    AND owner = current_setting('app.actor', true)
  );

CREATE POLICY agent_kv_delete ON agent_kv FOR DELETE
  USING (
    tenant_id = current_setting('app.tenant_id', true)
    AND owner = current_setting('app.actor', true)
  );

-- Grants for the runtime role, when the init script created it.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'chatbot_app') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON agent_kv TO chatbot_app;
  END IF;
END
$$;
