# Data model

How data is stored, isolated between tenants, kept, exported and erased. Phase: F1 (first tables, event bus), F2 (tenant tables, RLS, audit, usage), F6 (versions, memory, handoff), F8 (vectors), F9 (retention, erasure, backups). Status tags are defined in `conventions.md`.

## 1. Principles

1. **Every tenant-owned table has `tenant_id NOT NULL`** and row-level security. A table without `tenant_id` is a deliberate, reviewed exception (for example global configuration).
2. **Ids are branded in code** and opaque in the API.
3. **Immutable records stay immutable:** bot versions, skill versions, items, usage records.
4. **Audit is append-only.**
5. **Test and live records are kept apart** with a `mode` column. (proposal)
6. **Domain objects are not rows.** Repositories map explicitly. No row is ever serialized to a response.
7. **No SQL outside `adapters-persistence/postgres`.** Queries are parameterized.
8. Postgres is the source of truth. Redis holds the queue, the event streams and rate-limit counters; nothing there is the only copy of anything that matters.

## 2. Row-level security (step by step)

| Piece            | Rule                                                                                                                                                                                             |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Roles            | `chatbot_owner` owns the schema and runs migrations. `chatbot_app` is the runtime role: **not the owner, no `BYPASSRLS`**. Created by `infra/docker/postgres/init/01-roles.sh`.                  |
| Enabling         | Every tenant table: `ENABLE` and **`FORCE ROW LEVEL SECURITY`**. Without `FORCE`, the table owner bypasses policies.                                                                             |
| Policy           | `USING (tenant_id = current_setting('app.tenant_id')::uuid)`, created in the same migration as the table.                                                                                        |
| Tenant context   | `withTenant(tenantId, fn)` opens a transaction, runs `SET LOCAL app.tenant_id = ...`, then `fn`. **Never a session-level `SET`**: pooled connections would carry the tenant to the next request. |
| Keys             | Composite unique and foreign keys `(tenant_id, ...)`. Unique and FK checks ignore RLS and can reveal another tenant's rows; composite keys close that channel.                                   |
| Missing context  | A query with no tenant context returns nothing (or fails). It never returns everything.                                                                                                          |
| Exports, backups | Use `row_security = off` so they **fail loudly** instead of returning partial data.                                                                                                              |
| Superusers       | Never used by the apps.                                                                                                                                                                          |
| CI test          | Walks `pg_catalog` and fails if any table with `tenant_id` lacks `ENABLE`, `FORCE`, or a policy.                                                                                                 |
| Isolation test   | Tenant A cannot read, update or infer tenant B's rows, including through unique-key collisions.                                                                                                  |

Decision 8 (RLS for everyone, or a dedicated schema or database for big tenants) is open. Recommendation: RLS for all, partition the hot tables by tenant, and revisit with load-test data in F9.

## 3. Table catalogue (proposal)

| Table                                    | Key columns and notes                                                                                                                                                | Phase |
| ---------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----- |
| `tenants`                                | id, name, status, region (open), retention settings                                                                                                                  | F2    |
| `signing_credentials`                    | tenant, key id, encrypted secret, previous secret and grace deadline, scopes, mode, status                                                                           | F2    |
| `end_user_tokens`                        | tenant, `external_id`, token reference (format open), attributes (capped), expiry, revoked-at                                                                        | F2    |
| `llm_credentials`                        | tenant, provider, alias, default flag, last four, status, validated-at, encrypted blob                                                                               | F2    |
| `conversations`                          | tenant, end-user `external_id`, `bot_version_id`, status, mode, created, last activity                                                                               | F1/F2 |
| `items`                                  | tenant, conversation, type, content, call id, order. **Append-only.**                                                                                                | F1    |
| `runs`                                   | tenant, conversation, `bot_version_id`, status, limits, error, mode, timestamps                                                                                      | F1    |
| `steps`                                  | tenant, run, index, intent and outcome, usage. Written **before** side effects.                                                                                      | F1    |
| `approvals`                              | tenant, run, call id, skill version, input hash, status, expiry, decided-by. Consumed once.                                                                          | F3    |
| `skills`, `skill_versions`               | slug, name, description, schemas, approval policy, URLs per environment, timeout, idempotent flag. Versions immutable.                                               | F3    |
| `mcp_servers`                            | tenant, URL, tool-list hash, OAuth token vault entry                                                                                                                 | F7    |
| `bots`                                   | tenant, name, draft (prompt, model, parameters, allowed skills, policy, knowledge ref)                                                                               | F2/F6 |
| `bot_versions`                           | tenant, bot, number, snapshot. **Immutable.**                                                                                                                        | F6    |
| `aliases`                                | tenant, bot, name, target version(s) and weights                                                                                                                     | F6    |
| `memory_entries`                         | tenant, scope, owner key, value, provenance (writer, run), size                                                                                                      | F6    |
| `usage_records`                          | tenant, run, step, bot version, model, tokens by type, cost, `pricing.version`. **Append-only.**                                                                     | F2    |
| `idempotency_keys`                       | tenant, key, request fingerprint, stored response, expiry (24 h)                                                                                                     | F5    |
| `audit_log`                              | tenant (nullable for platform actions), actor, action, target, when, origin, executor (user or command). **Append-only: `REVOKE UPDATE, DELETE` from the app role.** | F2    |
| `webhook_endpoints`                      | tenant, URL, API version, secrets (encrypted), status                                                                                                                | F5    |
| `webhook_deliveries`                     | endpoint, event id, attempts, next attempt, outcome                                                                                                                  | F5    |
| `knowledge_bases`, `documents`, `chunks` | tenant, embedding model and dimension, provenance, citation data, vector. Partitioned by tenant for large ones.                                                      | F8    |
| `price_table`                            | Versioned model prices (global, no `tenant_id`; reviewed exception)                                                                                                  | F2    |

Global policy is configuration, not a tenant table.

## 4. Audit log (decided, standard section 10)

Every action that changes someone's access or a tenant's configuration leaves a row: **who, what, when, from where**. Nothing modifies or deletes it. Changes made by migrations or commands leave the same kind of row with the executor identified, so history never has unexplained gaps.

Events covered: tenant creation; signing credential issued, rotated, revoked; LLM credential added, replaced, removed; skill registered, versioned, enabled, disabled; bot published; alias moved; policy changed; approvals decided; handoffs; end-user token revocation; webhook endpoint changes; data erasure and export; offboarding. Introduced in **F2**, not F9.

## 5. Redis usage

| Use             | Notes                                                                                              |
| --------------- | -------------------------------------------------------------------------------------------------- |
| Queues (BullMQ) | `runs` queue with `jobId = runId`; webhook delivery queue (F5). Payloads hold ids only.            |
| Event streams   | One stream per run with sequential ids, replay window, trimmed after the run ends plus the window. |
| Rate limits     | Counters keyed with the tenant.                                                                    |
| Configuration   | `maxmemory-policy noeviction` is mandatory; any other policy can silently drop queued jobs.        |

## 6. Retention and erasure (F2 basics, F9 complete)

| Item                 | Rule                                                                                                                                                                                                                                                                                                              |
| -------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Retention            | Configurable per tenant (basic in F2). Applies to conversations, items, memory, traces and knowledge content.                                                                                                                                                                                                     |
| End-user erasure     | "Without undue delay" (GDPR Art. 17): one operation removes the user's messages, memory, attributes, tokens, trace content and retrieved data.                                                                                                                                                                    |
| Export               | Per end user and per tenant, run by command.                                                                                                                                                                                                                                                                      |
| Offboarding          | When a contract ends, data is deleted or returned. Audited command.                                                                                                                                                                                                                                               |
| Processor role       | The platform is a processor of the tenant's data (Art. 28): documented instructions, authorization for sub-processors, help with subject requests, delete or return at the end. A DPA and a sub-processor list are needed. Under BYOK the LLM provider acts under the tenant's own contract, and the DPA says so. |
| Idempotency and logs | Contain no personal data.                                                                                                                                                                                                                                                                                         |
| Traces               | Message content is **off by default**, opt-in per tenant, and stored by reference (`_ref`) in tenant storage, not on the span. (decision 9 open; recommendation as stated)                                                                                                                                        |
| Residency            | Open (decision 10). It decides the KMS, the region of every store and the sub-processor list. Decide before F9.                                                                                                                                                                                                   |

## 7. Migrations

- Forward-only. Run as `chatbot_owner`, never as the runtime role.
- A migration that creates a tenant table also enables RLS, forces it and creates its policy.
- Destructive changes, persisted-format changes and anything that alters existing data are **high risk**: they need explicit confirmation and their own review.
- A migration that changes access or tenant configuration writes an audit row with the migration as executor.
- Prefer backward-compatible changes so a deploy can roll back.

## 8. Backups and recovery (F9)

Backups, restore drills and disaster recovery with defined recovery point and recovery time objectives. The objectives are open. Restores and exports use `row_security = off` deliberately so they fail loudly.

## 9. Open items

| Item                                                     | Status                     |
| -------------------------------------------------------- | -------------------------- |
| RLS only, or dedicated tier for big tenants (decision 8) | open                       |
| Data residency (decision 10)                             | open                       |
| Trace content default (decision 9)                       | open (recommendation: off) |
| Table and column details                                 | proposal                   |
| Recovery objectives                                      | open                       |
