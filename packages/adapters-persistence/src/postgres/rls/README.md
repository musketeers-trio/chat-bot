# packages/adapters-persistence/src/postgres/rls

> **Built in:** F2

Tenant context for row-level security.

## What to build

- `withTenant(tenantId, fn)`: opens a transaction, runs `SET LOCAL app.tenant_id = ...`, then `fn`.
- Policy template: `USING (tenant_id = current_setting('app.tenant_id')::uuid)`.
- Exports use `row_security = off` so they fail loudly instead of silently returning partial data.

## Rules

- The runtime connects as `chatbot_app` (not owner, no `BYPASSRLS`). Otherwise RLS is bypassed.
- Never use a session-level `SET`. Pooled connections would leak the tenant.

## Done when

- Tests: tenant A cannot read, update or infer tenant B rows, including through unique-key collisions.

Package guide: [../../../README.md](../../../README.md)
