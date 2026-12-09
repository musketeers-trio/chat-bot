# packages/adapters-persistence/src/postgres

All PostgreSQL code of the platform. Nothing outside this folder writes SQL.

```
postgres/
  schema/         Drizzle tables, one file per aggregate
  migrations/     SQL migrations, run as chatbot_owner
  rls/            withTenant and policy templates
  repositories/   implementations of the persistence ports
```

Build order: `schema` and `migrations` (F1), `rls` and `repositories` together (F2: no repository ships without RLS). Roles and default privileges are defined in `infra/docker/postgres/init/01-roles.sh`.

Package guide: [../../README.md](../../README.md)
