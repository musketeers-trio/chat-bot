/**
 * One key-value table behind both the Strands session snapshots and the memory stores.
 *
 * Every row has a tenant and an owner: `user:<id>` for one end user, `company` for what the whole
 * company shares. Row-level security decides who may do what, not the application:
 *
 * - read: the tenant's own rows and the company's shared rows;
 * - write and delete: only rows whose owner is the acting party. A user can never write a
 *   `company` row, and the company can never be impersonated by a user id (owners carry a type).
 *
 * `FORCE` makes the table owner subject to it too. A setting that is not set makes the policy
 * compare with NULL, so the query sees nothing: it fails closed.
 *
 * The role is created here only so the spike is self-contained; production gets it from infra.
 */
export const AGENT_STORE_SQL = `
DO $$
BEGIN
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'chatbot_app') THEN
    CREATE ROLE chatbot_app NOLOGIN;
  END IF;
END
$$;

CREATE TABLE IF NOT EXISTS agent_kv (
  tenant_id  text        NOT NULL,
  owner      text        NOT NULL,
  key        text        NOT NULL,
  data       bytea       NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, owner, key)
);

ALTER TABLE agent_kv ENABLE ROW LEVEL SECURITY;
ALTER TABLE agent_kv FORCE ROW LEVEL SECURITY;
GRANT SELECT, INSERT, UPDATE, DELETE ON agent_kv TO chatbot_app;

CREATE POLICY agent_kv_select ON agent_kv FOR SELECT TO chatbot_app
  USING (
    tenant_id = current_setting('app.tenant_id', true)
    AND (owner = current_setting('app.actor', true) OR owner = 'company')
  );

CREATE POLICY agent_kv_insert ON agent_kv FOR INSERT TO chatbot_app
  WITH CHECK (
    tenant_id = current_setting('app.tenant_id', true)
    AND owner = current_setting('app.actor', true)
  );

CREATE POLICY agent_kv_update ON agent_kv FOR UPDATE TO chatbot_app
  USING (
    tenant_id = current_setting('app.tenant_id', true)
    AND owner = current_setting('app.actor', true)
  )
  WITH CHECK (
    tenant_id = current_setting('app.tenant_id', true)
    AND owner = current_setting('app.actor', true)
  );

CREATE POLICY agent_kv_delete ON agent_kv FOR DELETE TO chatbot_app
  USING (
    tenant_id = current_setting('app.tenant_id', true)
    AND owner = current_setting('app.actor', true)
  );
`;
