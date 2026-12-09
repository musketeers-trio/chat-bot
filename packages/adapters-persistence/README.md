# @chatbot/adapters-persistence

PostgreSQL repositories with row-level security, and Redis-backed event bus and rate limiter.

|                 |                                                                                                                                  |
| --------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| **Layer**       | Adapter                                                                                                                          |
| **Built in**    | F1 (event bus, first tables), F2 (RLS, tenant tables), F6 (versions, handoff, memory), F8 (vectors), F9 (rate limits, retention) |
| **May import**  | `@chatbot/domain`, `@chatbot/ports`, Drizzle, `pg`, `ioredis` or similar                                                         |
| **Imported by** | `apps/*`                                                                                                                         |

## Structure

```
src/
  postgres/
    schema/         Drizzle table definitions
    migrations/     SQL migrations (run as chatbot_owner)
    rls/            withTenant, policy templates
    repositories/   one class per port
  redis/
    event-bus/      per-run Streams with sequential ids
    rate-limit/     counters for limits and quotas
```

## How to implement

1. **Roles first.** `infra/docker/postgres/init/01-roles.sh` creates `chatbot_owner` (migrations) and `chatbot_app` (runtime, no `BYPASSRLS`, not owner). Apps connect as `chatbot_app` only. Otherwise RLS is silently bypassed.
2. **Schema.** `tenant_id NOT NULL` on every tenant table. Composite unique keys and foreign keys `(tenant_id, ...)` so unique and FK checks cannot reveal another tenant's rows.
3. **RLS (F2).** In the same migration that creates the table: `ENABLE` and `FORCE ROW LEVEL SECURITY` and a policy `USING (tenant_id = current_setting('app.tenant_id')::uuid)`.
4. **`withTenant(tenantId, fn)`.** Opens a transaction, runs `SET LOCAL app.tenant_id = ...`, then `fn`. Never a session-level `SET` (pooled connections would carry the tenant over).
5. **Repositories.** Implement each persistence port, mapping rows to domain objects explicitly. Run the shared contract suites from `@chatbot/ports/testing` against a real Postgres.
6. **Event bus (F1).** Redis Streams per run, sequential ids, replay from `Last-Event-ID`, trim after the run ends.
7. **Exports and backups** use `row_security = off` so they fail loudly instead of returning partial data.
8. **F8.** `vector` extension is already created by the init script. Partition vector tables by tenant; one shared ANN index lets tenants affect each other.

## Rules

- Redis must run with `maxmemory-policy noeviction`. The compose file sets it.
- Migrations are forward-only. Destructive migrations and persisted-format changes are high-risk and get their own review.
- No SQL outside this package.

## Testing

Tests need a real Postgres and Redis (`pnpm infra:up`). **CI test:** walk `pg_catalog` and fail if any table with `tenant_id` lacks RLS enabled, forced, and a policy. **Isolation test:** tenant A cannot read, update or infer tenant B rows, including via unique-key collisions.

## Done when (F2)

- The isolation and catalog tests pass.
- No migration can add a tenant table without RLS.
