# infra/docker/postgres

PostgreSQL 17 with pgvector for local development.

## Roles (why there are two)

| Role            | Used by                   | Can do                                                           | Cannot do                   |
| --------------- | ------------------------- | ---------------------------------------------------------------- | --------------------------- |
| `postgres`      | Docker bootstrap          | Everything (superuser)                                           | -                           |
| `chatbot_owner` | Migrations                | Owns the database and `public` schema, creates tables            | Be used by the running apps |
| `chatbot_app`   | `apps/api`, `apps/worker` | `SELECT/INSERT/UPDATE/DELETE` on tables owned by `chatbot_owner` | Create objects, bypass RLS  |

Row-level security only protects data when the runtime role is **not** the table owner and has no `BYPASSRLS`. If the apps connected as the owner or as a superuser, every policy would be ignored. See ADR 0003.

## Connection strings

See `.env.example`: `DATABASE_URL` (runtime, `chatbot_app`) and `DATABASE_MIGRATION_URL` (migrations, `chatbot_owner`).

## How to implement the next steps

- **F1-F2:** the first migration (in `packages/adapters-persistence/src/postgres/migrations`) creates tables as `chatbot_owner`. Default privileges already grant `chatbot_app` the right access.
- **F2:** every tenant table is created with `ENABLE` and `FORCE ROW LEVEL SECURITY` and a policy on `app.tenant_id`.
- **F8:** the `vector` extension is already installed by `init/01-roles.sh`.
- **Tests:** integration tests that need Postgres use this container, or a throwaway database created by `chatbot_owner`.
