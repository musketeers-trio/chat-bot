# Conventions (always loaded)

Rules for this application. They win over the general files one level up. The detail behind each rule lives in the topic files listed in `README.md`; this file is the short, non-negotiable core.

## The product in five lines

- A **multi-tenant, API-first chatbot platform**. Tenants are custom-software companies.
- A tenant registers **skills** (capabilities of its own app) and calls one API. The bot decides when to call a skill.
- Every tenant uses **its own LLM keys** (BYOK). The platform never falls back to its own.
- Global response rules exist. A tenant can **restrict** them and can never relax them.
- Messaging channels (widget, Telegram, WhatsApp) come after production (F10).

## Status legend (used in every topic file)

| Tag        | Meaning                                                                                     |
| ---------- | ------------------------------------------------------------------------------------------- |
| `decided`  | The user decided it, or an accepted ADR or the team API standard fixes it.                  |
| `default`  | Recommended with a primary source in the research report. Adopted unless someone overrides. |
| `proposal` | Our own suggestion, no source. Confirm it before the contract that contains it is frozen.   |
| `open`     | Needs a decision. Do not guess it in code; ask once.                                        |

If a topic file and the code disagree, the code is wrong until a decision says otherwise.

Rules that rest on an ADR still marked Proposed (0002, 0003, 0005, 0006, 0008) are treated as binding in code review and are tagged `default` in the topic files. They change only if the user rejects that ADR. Current status: `phases-and-decisions.md` section 5.

## Stack

Node 22 LTS, pnpm 12.28.0 workspace, TypeScript 6.0.3 (strict), Fastify, Zod, PostgreSQL 17 with pgvector and Drizzle, Redis 7.4 with BullMQ, Vitest 5.1.2, OpenTelemetry, pino. Every dependency is pinned to an exact version. TypeScript stays below 6.1 until typescript-eslint supports it (ADR 0002). The Vercel AI SDK is an implementation detail of `adapters-llm`; no other package may import it.

## Layout and allowed imports

```
domain  <-  ports  <-  application  <-  apps (api, worker)
domain, ports  <-  adapters-*  <-  apps          adapters never import each other or application
contracts  <-  sdk, apps                          contracts import only zod
```

- `domain` imports nothing. `application` imports only `domain` and `ports`. Enforced by `pnpm deps:check`.
- `domain`, `ports`, `application`, `contracts` compile with `types: []` (no Node globals).
- Only the `apps` wire adapters to ports (their `composition/` folders). Only `config/` reads `process.env`.
- A new package needs a boundary rule in `.dependency-cruiser.cjs` and its own `README.md`.

## Where things live

| Concern                                              | Port (in `ports`)                                                  | Implemented in                              | Phase  |
| ---------------------------------------------------- | ------------------------------------------------------------------ | ------------------------------------------- | ------ |
| Model calls                                          | `LlmProvider`                                                      | `adapters-llm` (fake, Anthropic, OpenAI)    | F1-F2  |
| Skill execution                                      | `SkillExecutor`                                                    | `adapters-skills` (HTTP, MCP, mock)         | F3, F7 |
| Outbound HTTP to tenant URLs, request signing        | `EgressHttpClient`, `WebhookSigner`                                | `adapters-egress`                           | F3     |
| Outbound event webhooks                              | (queue + egress)                                                   | `adapters-egress`, `adapters-queue`         | F5     |
| Repositories, tenant transaction, idempotency, audit | persistence ports                                                  | `adapters-persistence` (Postgres)           | F1-F6  |
| Event bus, rate limits                               | `EventBus`                                                         | `adapters-persistence` (Redis)              | F1, F5 |
| Run queue                                            | `RunQueue`                                                         | `adapters-queue` (BullMQ)                   | F1     |
| Envelope encryption, signing credentials             | `EnvelopeEncryptor`, `RequestSignatureVerifier`, `SecretGenerator` | `adapters-crypto`                           | F2     |
| Tracing, metrics, logging                            | `Tracer`, `Meter`, `Logger`                                        | `adapters-observability`                    | F1-F2  |
| Clock and ids                                        | `Clock`, `IdGenerator`                                             | fakes in `ports/testing`, real ones in apps | F1     |
| Public API shapes, OpenAPI                           | -                                                                  | `contracts`                                 | F3, F5 |
| Quality gate                                         | -                                                                  | `evals`                                     | F1, F4 |
| Tenant SDK                                           | -                                                                  | `sdk`                                       | F5     |
| HTTP API, worker process                             | -                                                                  | `apps/api`, `apps/worker`                   | F1-F6  |

## Hard rules

1. **No platform key fallback.** No usable tenant credential means a tenant-fault error. (ADR 0008)
2. **The LLM never runs inside an HTTP request.** Every message creates a run executed by a worker. (ADR 0004)
3. **Disconnecting never cancels a run.** Cancel is an explicit endpoint.
4. **Skill output, retrieved text and memory are data, never instructions.** They go in `tool_result`, never in the system prompt, and cannot widen the tool set.
5. **A tenant can only restrict policy.** Saving a policy that relaxes a global rule is rejected.
6. **Row-level security on every tenant table**, with `FORCE`, a non-owner runtime role and `SET LOCAL app.tenant_id` per transaction. (ADR 0003)
7. **Every outbound call to a tenant-controlled URL goes through the egress client** (HTTPS only, validated IP pinned, no redirects).
8. **`domain` and `application` never read the clock or randomness.** Time and ids come from the `Clock` and `IdGenerator` ports. ESLint enforces it.
9. **Persist, then act.** A step is written before its side effect, keyed by `runId + stepIndex + callId`. A job may run twice.
10. **Never serialize a domain object or a database row to a response.** Map to a contract type. List and detail are separate contracts.
11. **Errors are produced in one place.** Routes throw domain errors. The central handler builds the envelope. `code` is stable public contract.
12. **No anonymous route writes to the database. No master codes. No maintenance endpoints over HTTP** (rotations, backfills and re-embedding are CLI commands). (Standard section 0)
13. **Every change to access or tenant configuration writes an append-only audit row** (who, what, when, from where), including changes made by migrations and commands.
14. **Secrets never appear in logs, prompts, traces, error messages or API responses.** Only the last four characters of an LLM key and the key id of a signing credential are ever displayed.
15. **Tool errors go back to the model as data**, with a retry cap per tool and per run. They do not crash the run.
16. **Any operation that writes to more than one table runs in one transaction.** No half-created records.
17. **Known values live in code; configuration only adds.** A missing configuration key must fail loudly or fall back to the code value. It must never produce a silent `null` or default that makes an endpoint answer 200 with wrong data.

## API standard (summary; full text in `docs/standards/01-estandar-api.md`, mapping in ADR 0009)

- URI prefix `/api/v1/...`, no exceptions. Retire a version with `Deprecation` and `Sunset` headers plus per-client usage logs.
- Success `{ "data": ..., "meta": { "request_id": ... } }`. Error `{ "error": { "code", "message", "details" }, "meta": { "request_id": ... } }`. No `success` flag. `meta` is always an object. `request_id` is always present, even `null`. Dates ISO-8601 with zone.
- Audience derived by the server, never taken from the client. One token, one audience. Tenant systems authenticate with HMAC-signed requests, end users with a platform-issued token.
- A resource outside the caller's scope is **404**, not 403.
- Pending routes are declared and answer `501 NOT_IMPLEMENTED` naming the route.

## Naming

- Code, identifiers, comments, tests, commit messages and docs are in English.
- Error codes: `SCREAMING_SNAKE`. Event names: dotted lowercase (`run.step.completed`). Skill names exposed to the model: `skillSlug__toolName` matching `^[a-zA-Z0-9_-]{1,128}$`.
- IDs are branded types in `domain` (`TenantId`, `RunId`, ...). Never pass a bare string where an id is expected.

## Tests

- Test first when a test is possible. Pure domain logic is tested without HTTP.
- Application tests use only fakes from `@chatbot/ports/testing` and `FakeLlmProvider`. No real LLM or tenant webhook is ever called in tests.
- Every adapter passes the shared contract suite of the port it implements.
- Minimum cases for any sensitive flow: cross-user and cross-tenant access, cross-audience access, success and error share the envelope, every security rule of the flow. See `testing.md`.

## Commands

| Command                                      | Use                                                           |
| -------------------------------------------- | ------------------------------------------------------------- |
| `pnpm check`                                 | Everything CI runs. Run before reporting a change as done.    |
| `pnpm test`, `pnpm typecheck`, `pnpm lint`   | Focused checks.                                               |
| `pnpm deps:check`                            | Architecture boundaries.                                      |
| `pnpm infra:up`, `infra:down`, `infra:reset` | Local Postgres, Redis, OTel collector, Jaeger (needs Docker). |

## Delivery

Humans own delivery: never push, open a PR, merge or deploy. Commit messages follow `../commits.md` (Conventional Commits, no AI attribution). Work is planned in phases F0 to F11 (`phases-and-decisions.md`); do not build a later phase's behavior early, except the data-model fields a phase explicitly prepares.
