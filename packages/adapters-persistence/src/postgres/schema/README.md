# packages/adapters-persistence/src/postgres/schema

> **Built in:** F1-F6

Drizzle table definitions.

## What to build

- One file per aggregate. Every tenant-owned table has `tenant_id NOT NULL`.
- Composite unique keys `(tenant_id, ...)` and composite foreign keys, so unique and FK checks cannot leak another tenant's rows.
- Indexes for the access paths of the repositories.

## Rules

- A table without `tenant_id` must be a deliberate, reviewed exception.
- The audit table is append-only: `REVOKE UPDATE, DELETE` from `chatbot_app`. Changes made by migrations or CLI commands also write an audit row with the executor identified (ADR 0009).

Package guide: [../../../README.md](../../../README.md)
