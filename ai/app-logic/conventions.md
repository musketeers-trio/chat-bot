# Conventions

Always loaded. Each rule names where it comes from, so you can read the full reasoning there.

## Follow the map

- Work happens phase by phase (`docs/mapa-plataforma.html`, F0-F11). Before a task, read its phase entry and the README of the folders it touches: each one says which phase builds it and when it is done.
- Do not build ahead. Code for a later phase goes in only if the current phase's README asks for it (for example, the run stores `botVersionId` from F2 on). Say so when a request falls outside the current phase.
- Pending API endpoints answer `501 NOT_IMPLEMENTED` with their name (ADR 0009, §13), so searching for the marker lists the work left.

## Architecture (ADR 0002)

- Layers: `domain` <- `ports` <- `application` <- `apps`; `domain`, `ports` <- `adapters-*` <- `apps`; `contracts` <- `sdk`, `apps`. `pnpm deps:check` enforces it.
- `domain` imports nothing. `application` imports only `domain` and `ports`. Adapters never import each other or `application`.
- `domain`, `ports`, `application` and `contracts` have no Node globals (`types: []`). In `domain` and `application`, time and ids come from the `Clock` and `IdGenerator` ports, never `Date.now()`, `new Date()` or `Math.random()` (ESLint enforces it).
- Third-party SDKs (`ai`, `@anthropic-ai/sdk`, `openai`, BullMQ, `pg`) live only in their adapter. `@openai/agents` is not used in the core.
- Only `apps/*/src/config/` reads `process.env`. Only `apps/*/src/composition/` wires adapters to ports. `api` and `worker` never import each other.
- A new package needs a boundary rule in `.dependency-cruiser.cjs` and its README before its code (`packages/README.md`).
- Dependencies are pinned to an exact version. TypeScript stays on 6.0.x until typescript-eslint supports 7.

## Domain code

- Use the glossary words exactly (`docs/glossary.md`): tenant, end user, bot, bot version, alias, conversation, run, step, item, skill, approval, policy. A new word goes in the glossary first.
- Ids are branded types with validating constructors (`TenantId`, `RunId`...). Every aggregate carries a `TenantId`.
- Expected failures are `Result` values, not exceptions. Illegal state transitions return an error; they never throw.
- Every domain error has a stable `code` and a `fault` (`tenant` or `platform`). The API turns the code into the error envelope; `fault` is never a response field.

## Tenancy and secrets (ADR 0003, 0008)

- Every tenant-owned table has `tenant_id`, `ENABLE` and `FORCE ROW LEVEL SECURITY`, a policy, and composite unique and foreign keys `(tenant_id, ...)`.
- Queries run inside `withTenant(tenantId, fn)`, which uses `SET LOCAL app.tenant_id`. Never a session-level `SET`. The persistence port has no cross-tenant method.
- An id from the URL or the body is a filter, never authorization. A resource outside the caller's scope answers 404, not 403.
- The platform never uses its own LLM keys for tenant traffic. Tenant keys are decrypted only in the worker, only for the call that needs them, and never reach logs, prompts, traces or responses.

## API (ADR 0009)

- Routes live under `/api/v1/...`. Responses are `{ data, meta }` or `{ error, meta }`, with `meta.request_id` always present.
- Request schemas are Zod in `contracts`. Route handlers call a use case and map the result to a contract type. Never serialize a domain object or a database row directly.
- Routes throw domain errors; one central handler builds error bodies with stable `SCREAMING_SNAKE` codes. Never leak internal messages.
- Tenant systems sign requests with HMAC. End users use a short-lived token our API issues (ADR 0010). No anonymous route writes to the database.
- Create operations from third parties accept `Idempotency-Key`. Maintenance tasks are CLI commands, never routes.

## Runs (ADR 0004, 0005)

- The LLM never runs inside an HTTP request. A message creates a run, the API returns its id, and a worker executes it.
- Persist a step before its side effect, keyed by `runId + stepIndex + callId`, so running a job twice never repeats an effect.
- Disconnecting does not cancel a run. Tool errors go back to the model as data, with a retry cap.
- The conversation log is our own item format. Provider shapes exist only inside `adapters-llm` mappers.

## Tests and checks

- Vitest, with `*.test.ts` next to the code. Domain transitions get table-driven tests covering legal and illegal cases.
- Adapters pass the contract tests in `@chatbot/ports/testing`. Never skip a contract test; fix the contract or the adapter.
- CI and evals use the fake LLM (`adapters-llm/src/fake`), never a real key.
- Each security rule of a sensitive flow gets a test: cross-tenant and cross-audience reads and writes, expired or revoked tokens, replayed calls.
- `pnpm check` (lint, format, typecheck, boundaries, tests) must pass before you report a change as done.

## Language

- Code, identifiers, error codes, commit messages and repository docs are in English. `docs/standards/` and the map stay in Spanish.
- Talk to the user in Spanish.
