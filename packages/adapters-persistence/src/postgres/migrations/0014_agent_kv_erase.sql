-- Erasing a conversation also erases the agent's session of it, and the intents of its runs. That
-- happens in the platform's transaction, not as the end user who owns the rows, so it needs a
-- delete rule of its own: only a transaction that sets `app.erase` to `on` may delete rows of its
-- tenant whoever owns them. Only the conversation-deletion path sets it. Every other delete keeps
-- the owner-only rule of `agent_kv_delete`; policies of one command add up, so both stay in force.
CREATE POLICY agent_kv_erase ON agent_kv FOR DELETE
  USING (
    tenant_id = current_setting('app.tenant_id', true)
    AND current_setting('app.erase', true) = 'on'
  );

-- A DELETE with a WHERE clause must also be allowed to see the rows it matches, so the erasure
-- needs the matching read rule. Both only apply while `app.erase` is on.
CREATE POLICY agent_kv_erase_select ON agent_kv FOR SELECT
  USING (
    tenant_id = current_setting('app.tenant_id', true)
    AND current_setting('app.erase', true) = 'on'
  );
