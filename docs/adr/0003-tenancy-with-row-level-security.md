# 0003. Multi-tenancy with shared tables and row-level security

- **Status:** Proposed
- **Date:** 2026-12-09

## Context

A leak of one tenant's conversations to another can end the product. The platform also stores secrets that belong to tenants.

## Decision

Shared tables, one `tenant_id` column on every tenant-owned table, and PostgreSQL row-level security as a second line of defense behind application checks.

- `ENABLE` and `FORCE ROW LEVEL SECURITY` on every tenant table. Without `FORCE`, the table owner bypasses policies.
- Two roles (created by `infra/docker/postgres/init/01-roles.sh`):
  - `chatbot_owner` owns the schema and runs migrations.
  - `chatbot_app` is the runtime role: not the owner, no `BYPASSRLS`.
- The tenant is set per transaction with `SET LOCAL app.tenant_id = ...` inside `withTenant(tenantId, fn)`. Never a session-level `SET`, because pooled connections would carry the tenant to the next request.
- Composite unique keys and foreign keys `(tenant_id, ...)`. Unique and FK checks ignore RLS and can reveal whether another tenant's row exists; composite keys close that channel.
- Exports and backups use `row_security = off` so they fail loudly instead of returning partial data.
- A CI test walks `pg_catalog` and fails when a table with `tenant_id` has no RLS enabled and forced, or no policy.

## Consequences

- Every query needs the tenant context. The `ports/persistence` interface has no cross-tenant method.
- Noisy neighbors are not solved by RLS. Per-tenant concurrency and quotas arrive in Phase 9.
- Vector tables (Phase 8) additionally need partitioning by tenant: one shared ANN index lets one tenant influence another's recall and speed.

## Open (decision 8)

Whether large tenants get a dedicated schema or database. Recommendation: RLS for everyone, partition the hot tables by tenant, and revisit with load-test data in Phase 9. The research gathered no benchmarks.
