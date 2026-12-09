# packages/ports/src/persistence

> **Built in:** F1-F6

Repositories and the unit of work.

## What to build

- One repository interface per aggregate: conversations, items, runs, steps, tenants, credentials, skills, bots, approvals, usage.
- `withTenant(tenantId, fn)`: runs `fn` in a transaction where the tenant context is set (RLS in F2).
- Idempotency store for `Idempotency-Key` (F5).
- `AuditLog.append(entry)`: who, what, when, from where. Append-only: no update, no delete (F2, ADR 0009).

## Rules

- Every method takes a tenant context. No cross-tenant query exists in the interface.
- Methods return domain objects, never rows.

Package guide: [../../README.md](../../README.md)
