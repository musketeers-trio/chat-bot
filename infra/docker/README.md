# infra/docker

Configuration files mounted into the containers defined in the root `docker-compose.yml`.

| Folder     | Mounted into                              | Notes                                              |
| ---------- | ----------------------------------------- | -------------------------------------------------- |
| `postgres` | `/docker-entrypoint-initdb.d` (read-only) | Runs once, on first start of an empty data volume. |
| `otel`     | `/etc/otelcol/config.yaml`                | Collector pipelines and exporters.                 |

Everything here is for local development. Passwords in compose defaults are throwaway values. Never reuse them anywhere else.

To re-run Postgres init scripts after changing them: `pnpm infra:reset` (this deletes all local data).
