# infra

Local development infrastructure and, later, deployment assets.

```
infra/
  docker/
    postgres/init/   first-start SQL and scripts (roles, extensions)
    otel/            OpenTelemetry collector configuration
```

The compose file is at the repository root: [docker-compose.yml](../docker-compose.yml).

| Service          | Image                                          | Port (localhost) | Purpose                                   |
| ---------------- | ---------------------------------------------- | ---------------- | ----------------------------------------- |
| `postgres`       | `pgvector/pgvector:pg17`                       | 5432             | Primary store, RLS, pgvector ready for F8 |
| `redis`          | `redis:7.4.12-alpine`                          | 6379             | Queue and event bus, `noeviction`         |
| `otel-collector` | `otel/opentelemetry-collector-contrib:0.166.0` | 4317, 4318       | Receives OTLP from the apps               |
| `jaeger`         | `jaegertracing/jaeger:2.23.0`                  | 16686            | Trace UI                                  |

Image tags were looked up on Docker Hub on 2026-12-09.

## Verification status

`docker-compose.yml` and the collector config were written and syntax-checked with Prettier. **They have not been started**: Docker is not installed on the machine where Phase 0 was scaffolded. First run on a machine with Docker:

```bash
pnpm infra:up
docker compose ps                    # all four services running, postgres and redis healthy
docker compose exec postgres psql -U chatbot_app -d chatbot -c "select current_user, rolbypassrls from pg_roles where rolname = current_user"
```

Expected: `chatbot_app` and `rolbypassrls = f`.

## Production

Not in scope until Phase 9: container images, deployment with rollback, a managed Postgres and Redis, KMS, an egress proxy in a private subnet, backups and disaster recovery.
