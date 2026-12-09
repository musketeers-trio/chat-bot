# packages/adapters-persistence/src/postgres/migrations

> **Built in:** F1-F8

SQL migrations.

## What to build

- Run as `chatbot_owner`, never as the app role.
- Each tenant table migration also enables RLS and creates its policy in the same file.

## Rules

- CI test walks `pg_catalog` and fails if any table with `tenant_id` lacks `ENABLE` and `FORCE ROW LEVEL SECURITY` plus a policy.
- Migrations are forward-only. Destructive changes need their own review (high-risk item).

Package guide: [../../../README.md](../../../README.md)
