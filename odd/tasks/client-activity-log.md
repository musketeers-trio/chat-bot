# Client activity log

Objective: a persisted log of what happens to each client (end user) and each company: what they write, connection problems and failures, visible by access level.
Branch: current (`feat/delete-conversation`, not committed; see Log). Delivery: ask-on-risk. Test runner: `pnpm test` (Vitest), `pnpm check` before done.

## Specs

- S1. "Gestionemos un log para ver qué le está pasando a cada cliente, qué escribe, si tiene algun problema de conexion, etc". A persisted, append-only event log: what the person writes, connection problems (stream dropped, skill API unreachable or timing out, LLM provider failing) and other failures.
- S2. "ambos, quiero como superadmin ver lo de todos, como cliente ver y como empresa tambien, pero a lo que tienen acceso". Three views by access: platform team (`super`) sees every company; a company sees only its own; a client (end user) sees only its own events.
- S3. User answer to "how should the client see its own log": "Vía backend de la empresa". The company queries with its API key, filtered by that person, and shows it to its client. No end-user login or `/me` audience is built.

Assumptions (proposal, to confirm):

- A1. An event holds metadata and a reference (`item_id`). The text a person wrote is read from `items` at query time (preview up to 200 chars, key patterns scrubbed), never copied into the log.
- A2. Closed set of event kinds in `domain`: `message.received`, `run.completed`, `run.failed`, `run.cancelled`, `run.requires_action`, `skill.failed`, `stream.disconnected`. Severity `info`, `warn` or `error`. A failure carries its named `code`.
- A3. `end_user.id` from `POST /conversations` is stored on the conversation (nullable column) so events can be filtered by person. Today it is accepted and not stored.
- A4. The platform team sees message text of every company, because the user asked for "lo de todos". A per-company opt-in for content (decision 9) is not built. Flagged in the Risk line.
- A5. Appending an event is best effort: a failed append never fails a message or a run.
- A6. Append-only. No retention or erasure yet (F9). The existing `activity_log` (platform team notes, free text) is untouched.
- A7. No tenant table has row-level security yet, so `client_events` follows the existing pattern (`tenant_id`, composite key). When RLS turns on, the platform team's cross-company read must be revisited.

Out of scope: an end-user login or `/me` routes; per-company opt-in for message content; retention and erasure; failed-authentication events (no company is known); metrics and traces (already exist).

## Tasks

- [x] T1 (S1, A2) Domain event types, `ClientEventLog` port, in-memory fake, shared contract suite. Route: inline. Commit: - (uncommitted). Evidence: RED (2 files failing, `asEndUserId is not a function`), GREEN domain + ports 105 passing (12 new), eslint, prettier, tsc and depcruise clean. Added `key` (idempotent append) and branded `EndUserId`, `ClientEventId`.
- [x] T2 (S1, A1, A3) Migration 0012 (`client_events`, `conversations.end_user_id`), Postgres adapter passing the contract suite. Route: inline. Commit: - (uncommitted). Evidence: RED (module missing), GREEN adapters-persistence 63 passing, 1 skipped (needs Docker, existing); table-catalog test updated for the new tenant table. Verified on PGlite only: grants, roles and RLS are not covered.
- [x] T3 (S2, A3) Store `end_user.id` on conversation creation. Route: inline. Commit: - (uncommitted). Evidence: RED (use case, 2 route tests), GREEN domain, ports, application, persistence (PGlite) and API suites. `POST /conversations` accepts `end_user: { id }` with or without a token (1 to 128 chars, 422 naming `end_user.id`); `end_user: {}` still asks for the token; messages route unchanged. Caught: `listByUser` built its own SELECT and would have broken on the new column.
- [x] T4 (S1, A1, A5) Emit `message.received` from intake, how runs end (`run.completed`, `run.failed`, `run.cancelled`), `run.requires_action` and `skill.failed` from the run engine. Route: inline. Commit: - (uncommitted). Evidence: RED (8 of 9 new tests failing on behavior, 147 existing passing), GREEN application 155 tests. `ActivityRecorder` (application service, never throws, logs only the error name) is injected into the engine, `handleMessage` and `cancelRun`; run endings reuse the idempotent `emitTerminalEvents`, so replays and `failExhaustedRun` are covered. Composition wired in API (standalone and api-only) and worker; standalone covered by a test. NOT verified: Postgres log through the real compositions (typechecked only), BullMQ worker path, roles and RLS.
- [x] T5 (S1, A5) Emit `stream.disconnected` from the SSE route when the client closes before `done`. Route: inline. Commit: - (uncommitted). Evidence: RED (test timed out, nothing recorded), GREEN API 112 tests; the timing-based pair was run 3 times in a row, 2 of 2 each time. A stream that ends on its own at `done` records nothing.
- [x] T6 (S2) Use case `listClientActivity` and console route `GET /api/v1/activity`: platform team sees all companies (and may narrow with `company_id`), a company user only their own (another company's id is a 404), text read from `items`, shortened to 200 characters with key patterns hidden. Route: inline. Commit: - (uncommitted). Evidence: RED (10 tests failing, route absent), GREEN 11 route tests.
- [x] T7 (S2, S3) The same route also serves the company's own API key (through the existing `companyActorOf`), which is how a company's backend shows a client their own events with `?end_user_id=`. Route: inline. Commit: - (uncommitted). Evidence: covered by the same 11 tests (key reads only its company, filters by person, never leaks another company, wrong key 401). No separate `/end-users/{id}/events` route was needed.
- [x] T8 Docs: `docs/api-reference.md` (new Activity log section, `end_user.id` row, limits) and `docs/frontend-integration.md` (console view). Route: inline. Commit: - (uncommitted). Evidence: prettier clean. The old text said `end_user.id` was "accepted and ignored"; corrected.

## Log

- L1 (2026-12-11, user, verbatim): "Gestionemos un log para ver qué le está pasando a cada cliente, qué escribe, si tiene algun problema de conexion, etc"
- L2 (2026-12-11, user, verbatim, answering which client and who sees it): "ambos, quiero como superadmin ver lo de todos, como cliente ver y como empresa tambien, pero a lo que tienen acceso"
- L3 (2026-12-11, user): chose "Vía backend de la empresa" for the client view.
- L4: Findings. Logging today is pino to stdout, 7 call sites, nothing persisted per client. `activity_log` (migration 0002) is global free text read only by `super` through `GET /log`. Roles in code are `super` and `company`; API keys resolve to a company. No end-user audience exists. The docs say logs hold no personal data and message content is opt-in per tenant by reference (`data-model.md` section 6, `observability-and-operations.md` section 3), which is why A1 stores a reference.
- L5: Engram mirror: auto mode blocked the first `mem_save` (a hook rewrites the call). Mirror pending until it can be written.
- L6: Finding that shaped T7: the code already has `companyActorOf`, an actor for routes shared by a company's console users and its own API key. One route covers the platform team, the company and the company's backend, so S3 needed no new audience.
- L7: Assumption A8 (proposal): a company sees the traffic that came through its API key (`tenant_id` = its company id). Conversations from the console's own chat live in the MVP tenant, so only the platform team sees those events.
- L8: Regression caught before closing: the docs said `end_user.id` was "accepted and ignored", so a company may already send a numeric id with its token. Rejecting it with a 422 would have broken conversation creation for that company. A whole number is now kept as text; other types still answer 422 naming `end_user.id`. RED test first.
- L9: Verified (by hand, no pnpm): vitest 629 passed, 3 skipped (need Docker, existing); tsc clean in domain, ports, application, adapters-persistence, api and worker; eslint, prettier and depcruise clean. NOT verified: the Postgres log through the real compositions (typechecked only), a run on the BullMQ worker, grants/roles/RLS (PGlite does not cover them), the platform team seeing every company once RLS is enabled (revisit per A7), and the Engram mirror.
