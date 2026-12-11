# Native HTTP skills

Objective: a company connects an API it already has (REST, own auth) as a skill, with no new code on its side. The platform calls it like the company's own app would.
Branch: current (`feat/delete-conversation`, not committed; see Log). Delivery: ask-on-risk. Test runner: `pnpm test` (Vitest), `pnpm check` before done.

## Specs

- S1. "Skills HTTP nativas (además de las webhook actuales)": a skill has a type `http` besides the signed-webhook type. "Las skills webhook actuales siguen existiendo".
- S2. An http skill is a normal REST call: `method`, `url` with `{param}` placeholders, `body: "arguments"`. "body: "arguments": los argumentos van tal cual como cuerpo JSON. En un GET van como query, y {id} en la URL se toma de los argumentos."
- S3. "Lo que la API responda se le pasa al modelo, como hoy." (tool result, errors stay named data.)
- S4. "solo HTTPS, sin seguir redirecciones (eso ya lo hacen)": every call goes through the egress client.
- S5. "Idempotency-Key: <webhook-id> en cada POST, para que un reintento no cree dos veces".
- S6. "marcar cada skill como lectura o escritura".
- S7. Assumption: skills actually run in a conversation. Today API and worker use `noSkills` and `tools: []`, and no `SkillInvoker` exists, so the execution path (webhook and http) is part of this feature.

Delegated identity (second slice, same feature):

- S8. "Al crear la conversación, el cliente entrega un token de la persona que habla: POST /conversations { "end_user": { "id": "45", "token": "<token corto de esa persona>" } }". User: "el token dura mas de 2 horas", so it is also accepted on each message (renewal) and capped at 24 h of storage.
- S9. "Musk lo guarda sellado solo mientras dura la conversación y lo envía como Authorization: Bearer ... en cada llamada a una skill." Only for an `http` skill with `auth: "user_token"`.
- S10. "Hoy una skill corre apenas el modelo la decide, y para crear cosas eso es arriesgado": a write with the person's credential must be confirmed by the person (confirmation itself is the next slice; until then such a skill is neither offered nor run, failing closed).
- Defaults chosen (proposal, to confirm): lifetime = min(company's `expires_at`, 24 h); `end_user.id` is accepted by no route yet (not stored); a 401 from the company's API with the credential becomes `skill.error.auth_required`.

Out of scope for this feature (recorded, decided later, same document or a follow-up):

- A per-skill approver setting (end user, operator or both) and an approval expiry: both wait for the end-user audience (F5) and a staff view (F11). Today any authorized caller of the conversation can decide.
- A fixed credential per connection (bearer, API key header, OAuth2 client credentials) for companies without users.
- OpenAPI import (needs a normalizer for the strict schema dialect).

## Tasks

- [x] T1 (S4) Egress client accepts GET, POST, PUT, PATCH, DELETE. Route: inline. Commit: - (uncommitted). Evidence: RED 4 failing, GREEN adapters-egress 31 passing, tsc clean.
- [x] T2 (S1, S2, S6) Skill record gets `kind`, `method`, `access` (read or write); migration 0007; Postgres registry and contract suite. Route: inline. Commit: - (uncommitted). Evidence: tsc RED then clean in ports, egress, persistence, application; 168 tests pass. NOT verified: migration 0007 and the Postgres registry against a real database (no Docker or psql on this machine).
- [x] T3 (S2, S3, S5) `SkillInvoker` implementation: webhook envelope and http call (path params encoded, query for GET, `Idempotency-Key`). Route: inline. Commit: - (uncommitted). Evidence: RED (module missing), GREEN 16 tests in adapters-skills.
- [x] T4 (S7) Real `SkillExecutor` and per-run tools resolver, wired in worker and API replacing `noSkills`. Route: inline. Commit: - (uncommitted). Evidence: RED (resolveTools test failing without the hook), GREEN; also fixed the stale BYOK wiring (`companyOf`) in worker, API and two tests.
- [x] T5 (S1, S2, S6) Console routes and use cases accept the http fields. Route: inline. Commit: - (uncommitted). Evidence: RED 3 route tests + 5 use-case tests, GREEN. Routes `/company/skills` did not exist and were added.

## Log

- L1 (2026-12-11, user, verbatim): "empecemos con el desarrollo, el token dura mas de 2 horas"
- L2: Context that led here (proposal pasted by the user, pieces 1 to 5). Piece 1 chosen first; pieces 3 and 4 follow, piece 2 last.
- L3: Finding: `apps/api/src/composition/standalone.ts` and `apps/worker/src/composition/compose.ts` wire `noSkills`; `RunToolsResolver` type exists but is unused; `EgressHttpClient` is POST only.
- L4: Full check run by hand (no pnpm on this machine): eslint, prettier, tsc per package, depcruise and vitest all clean; 448 tests pass, 3 skipped (need Docker). The depcruise cycle in `console/types.ts` and `skills.ts` existed before this feature and was fixed by moving `SkillDeps` to `types.ts`.
- L5: Not verified: migration 0007 and the Postgres registry against a real database; a real HTTP call to a company API; the worker and API composition at runtime (only typechecked).
- [x] T6 (S9) Sealed credential per conversation: `endUserCredentials` repository (memory and Postgres), migration 0008, removed with the conversation. Evidence: RED 3 contract tests, GREEN in memory and PGlite.
- [x] T7 (S8) The credential is accepted on `POST /conversations` and on each message (`end_user.token`, optional `end_user.expires_at`), validated, sealed with the conversation id as AAD, stored in the same transaction, never echoed. Evidence: RED 7 use-case and 4 route tests, GREEN.
- [x] T8 (S9, S10) Skill `auth` (`none` or `user_token`, http only); executor opens the credential and passes it; invoker sends `Authorization: Bearer` (http only) and maps 401 to `skill.error.auth_required`; a write with the credential is not offered and not run. Evidence: RED 6 tests, GREEN; console validation and advice.
- [x] T9 (S10) Confirmation before writes: skill `confirm` (default on for a write, never off for a write with the person's credential), pending approvals bound to the exact arguments (SHA-256 of canonical JSON of skill and arguments), `GET` and `POST /runs/:id/approvals`, run pauses and resumes, rejection goes to the model as data. Decided by: the company's API key or the console user who owns the thread (decision 3: user said "Ambos"). Evidence: RED in engine (4), use case (4), routes (3), console (4); GREEN.
- L6: Correction: the Postgres code is verified. The persistence and skill-registry contract suites run against PGlite (real PostgreSQL in WebAssembly), so migrations 0007 and 0008 and their SQL are executed in the suite. PGlite does not cover roles, RLS or pooling. L5 should read: not verified are a real call to a company API and the composition at runtime.
- L7: Verified (by hand, no pnpm): eslint, prettier, tsc per package, depcruise, vitest 481 passed, 3 skipped.
- L8: Decision 3 answered by the user: "Ambos" (the person and the operator may both decide). Implemented as: whoever can already reach the run decides (company API key, or the console user who owns the thread), recorded in `decided_by`. A separate staff-operator view and `/me/runs/:id/approvals` are not built.
- L9: Catch: the run queue uses `jobId = runId` and drops a second enqueue of the same run, so a resume would have been lost silently. `RunJob.resumeKey` gives each resume its own job id (memory queues tested by contract; BullMQ implemented but NOT tested here: no Redis).
- L10: Verified (by hand): eslint, prettier, tsc per package, depcruise, vitest 520 passed, 3 skipped. Not verified: BullMQ resume against Redis, a real HTTP call to a company API, composition at runtime, RLS and roles (PGlite does not cover them). Spec deviation: no signed approval token (the input hash binds the decision to the arguments); noted as a default in `skills-and-approvals.md`.
