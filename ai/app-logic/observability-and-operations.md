# Observability and operations

How the app is observed, configured, run locally, maintained and deployed. Phase: F0 (local infra, CI), F1 (tracing, logging, metrics), F2 (cost, redaction), F9 (deployment, limits, DR, runbooks), F11 (analytics). Status tags are defined in `conventions.md`.

## 1. Tracing

| Item            | Rule                                                                                                                                                                                                                           |
| --------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Spans           | `invoke_agent` (the run), `chat` (each model call), `execute_tool` (each skill call). Every run produces one complete trace.                                                                                                   |
| Conversation id | `gen_ai.conversation.id` is the **real** conversation id. The spec forbids invented UUIDs.                                                                                                                                     |
| Our attributes  | `tenant.id`, cost, `pricing.version`, bot version. The OpenTelemetry GenAI conventions define no cost or tenant fields.                                                                                                        |
| Mapping layer   | **One file** in `adapters-observability/src/semconv` maps our events to GenAI attribute names. The conventions are still in Development status (moved to `semantic-conventions-genai`), so a rename must be a one-file change. |
| Bootstrap       | The SDK is imported before everything else in each app.                                                                                                                                                                        |
| No vendor types | No OpenTelemetry type crosses the ports.                                                                                                                                                                                       |
| Content         | Prompts and tool arguments are **off by default**, opt-in per tenant, stored by reference (`_ref`). The collector also deletes content attributes as defense in depth.                                                         |
| Local viewing   | Jaeger at `http://localhost:16686`.                                                                                                                                                                                            |

## 2. Metrics

Tokens by type, cost, latency per step and per tool, run outcomes (completed, failed, cancelled), tool error counts by named error, approval counts and wait times, handoff rate and time to first human response, queue depth and age, rate-limit rejections. All labeled by tenant and bot version where it does not explode cardinality (cardinality limits open).

## 3. Logging

- Structured (pino). Always attach tenant, conversation, run, trace and request ids.
- Redaction paths: signing secrets, LLM keys, `authorization` headers, webhook secrets, end-user tokens, end-user claims.
- **Test:** run a full conversation with every secret type present and assert zero matches for key patterns across all logs and exported spans.
- Never log job payloads that could hold tenant data.

## 4. Cost reporting

Per turn, per tenant, per bot version and model: tokens by type, cost, `pricing.version`. Exposed through the usage endpoint and metrics. It reports what the tenant spends with its own provider. Platform billing is separate (F11). (`byok-and-llm.md` section 11)

## 5. Configuration

One validated schema per app. Nothing else reads `process.env`. Startup fails fast on invalid configuration; production refuses the local KEK.

| Variable                      | Purpose                                                                                                                     | Phase |
| ----------------------------- | --------------------------------------------------------------------------------------------------------------------------- | ----- |
| `NODE_ENV`                    | `development` or `production`                                                                                               | F0    |
| `LOG_LEVEL`                   | Log verbosity                                                                                                               | F1    |
| `DATABASE_URL`                | Runtime connection as `chatbot_app` (RLS applies)                                                                           | F1    |
| `DATABASE_MIGRATION_URL`      | Migrations only, as `chatbot_owner`                                                                                         | F1    |
| `REDIS_URL`                   | Queue, event streams, limits                                                                                                | F1    |
| `OTEL_SERVICE_NAME`           | Service name in traces                                                                                                      | F1    |
| `OTEL_EXPORTER_OTLP_ENDPOINT` | Collector address                                                                                                           | F1    |
| `LOCAL_KEK`                   | Development-only key-encryption key (32 random bytes, base64)                                                               | F2    |
| Compose variables             | `POSTGRES_PORT`, `REDIS_PORT`, `POSTGRES_SUPERUSER_PASSWORD`, `OWNER_DB_PASSWORD`, `APP_DB_PASSWORD` (throwaway dev values) | F0    |

Production secrets come from a secret manager, never from a file.

## 6. Local infrastructure (F0)

`docker-compose.yml` at the repository root. All ports bind to `127.0.0.1`.

| Service          | Image                                          | Port       | Purpose                                  |
| ---------------- | ---------------------------------------------- | ---------- | ---------------------------------------- |
| `postgres`       | `pgvector/pgvector:pg17`                       | 5432       | Primary store, two roles, `vector` ready |
| `redis`          | `redis:7.4.12-alpine`                          | 6379       | Queue, events; `noeviction`              |
| `otel-collector` | `otel/opentelemetry-collector-contrib:0.166.0` | 4317, 4318 | Receives OTLP, drops content attributes  |
| `jaeger`         | `jaegertracing/jaeger:2.23.0`                  | 16686      | Trace UI                                 |

**Verification status:** written and syntax-checked, not yet started (Docker was not installed where Phase 0 was scaffolded). The first run on a machine with Docker should confirm all four services run, Postgres and Redis are healthy, and `chatbot_app` has `rolbypassrls = f`.

## 7. Operator commands (CLI, never HTTP)

Maintenance is a console command, audited with the executor identified. Names are not fixed yet; the capabilities are (decided, standard section 0).

| Capability                                                                                     | Phase     |
| ---------------------------------------------------------------------------------------------- | --------- |
| Run migrations as `chatbot_owner`                                                              | F1        |
| Create a tenant                                                                                | F2        |
| Issue, rotate, revoke a signing credential (until the dashboard exists)                        | F2        |
| Rewrap data keys after a master-key rotation                                                   | F2        |
| Seed permissions (never reassigns existing role permissions unless an explicit flag is passed) | F2        |
| Diagnose entitlement mapping (if plans exist)                                                  | open      |
| Re-embed a knowledge base                                                                      | F8        |
| Export and erase an end user or a tenant                                                       | F9        |
| Offboard a tenant                                                                              | F9        |
| Backfills and one-off data fixes                                                               | as needed |

## 8. Continuous integration

| Job       | Runs                                             | Blocks merge |
| --------- | ------------------------------------------------ | ------------ |
| `check`   | lint, format check, typecheck, boundaries, tests | yes          |
| `compose` | `docker compose config --quiet`                  | yes          |
| `audit`   | `pnpm audit --audit-level high`                  | recommended  |

Planned: F1 evals harness with the fake LLM; F2 Postgres and Redis service containers (RLS catalog and isolation tests); F4 red-team job and the `pass^3` gate; F9 image build and deployment with rollback. The workflow has not run yet (the repository had no remote or commits when it was written).

## 9. Production hardening and deployment (F9)

| Area              | Plan                                                                                                                                                                |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Limits and quotas | Per tenant, per bot, per endpoint. Per-tenant concurrency in the queue (mechanism not researched; evaluate and record an ADR).                                      |
| Compliance        | Retention, erasure, export, offboarding, DPA, sub-processor list. (`data-model.md`)                                                                                 |
| Audit             | Already running since F2. F9 adds read access and review.                                                                                                           |
| Load and chaos    | Load test reaches the agreed SLO with a noisy tenant active and without degrading others. SLO values are open.                                                      |
| Security          | External pentest with no open critical findings. Threat-model review.                                                                                               |
| Build and deploy  | Apps are bundled for production (they run from TypeScript sources in development). Container images. Deployment with rollback. Staging and production environments. |
| Egress            | Proxy in a private subnet.                                                                                                                                          |
| Data              | Managed Postgres and Redis, KMS, backups, restore drills, DR with defined objectives.                                                                               |
| Runbooks          | One per failure mode: stalled queue, provider outage, credential storm, key rotation, tenant erasure.                                                               |

## 10. Health

`/healthz` answers when the process is alive. `/readyz` answers when Postgres and Redis are reachable. Both are read-only and outside the API surface. (proposal)

## 11. Analytics and feedback (F11)

Volume, resolution, cost by model, handoffs and feedback, with end-user feedback linked to traces. A/B comparisons per bot version show latency, tokens, cost and scores.

## 12. Open items

| Item                                | Status                |
| ----------------------------------- | --------------------- |
| SLOs and load targets               | open                  |
| Recovery point and time objectives  | open                  |
| Metric label cardinality limits     | open                  |
| CLI command names                   | open                  |
| Per-tenant concurrency mechanism    | open (evaluate in F9) |
| Data residency and hosting provider | open                  |
