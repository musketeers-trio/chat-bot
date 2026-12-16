# End-user tokens (embeddable widget, phase 1)

Objective: a company's backend mints a short-lived token for one of its users, and that token alone can use the end-user routes, seeing only that user's own conversations. First slice of the embeddable widget (ADR 0011, pulled forward from F10).
Branch: `feat/embed-end-user-tokens`. Delivery: ask-on-risk. Test runner: `pnpm test` (Vitest), `pnpm check` before done.

## Specs

- S1. "Sí, fase 1" (phase 1 of ADR 0011): "`POST /api/v1/end-user-tokens` (firmado, scope `end-user-tokens:create`, `Idempotency-Key`, fila de auditoría)".
- S2. "grupo de rutas `end_user` que solo ve lo propio": the end-user audience reaches only conversations, messages, runs, approvals and events of its own user. Anything else is 404 (ADR 0010, point 4).
- S3. "errores idénticos para token inválido, vencido o revocado": the same `UNAUTHENTICATED` answer for wrong, expired and revoked tokens (ADR 0010, point 6).
- S4. "Tests de acceso entre usuarios, tenants y audiencias; sobre de éxito y error igual".
- S5. ADR 0010 point 5/7: tokens are bound to the tenant and `external_id`; `attributes` come only from the signed backend call, with a capped size.
- S6. ADR 0011 point 5/6: opaque random token stored hashed; 15 minutes of life; no refresh token.
- S7. ADR 0011 point 11: the token carries a `kind` (`identified` now); every end-user route reads identity through one function.

Assumptions (proposal, to confirm):

- A1. The minting call is authenticated with the company's `mk_live_` bearer key (what `authenticate` does today). HMAC signing and the `end-user-tokens:create` scope do not exist in the code yet (no scope concept anywhere); the whole company key may mint. Revisit with the Phase 2 signature ADR.
- A2. `Idempotency-Key` is already an allowed header but no idempotency store exists. This slice does not deduplicate: each call mints a new token. Flagged, not built.
- A3. The token table is platform-level like `api_keys` (company id, no RLS), because the lookup by hash happens before the tenant is known. ADR 0003 says RLS on tenant tables, but no console table has it yet.
- A4. Ownership reuses `conversations.end_user_id` (migration 0012): an end-user token sees a conversation only if it has the same tenant and `end_user_id = external_id`. No domain change.
- A5. Attributes: at most 16 entries, key 1 to 64 chars, value a string up to 256 chars, number or boolean. Over that is 422.
- A6. The existing `end_user.token` in `POST /conversations` (the company's credential for calling its own API as that person) is a different thing and stays untouched.
- A7. Minting writes one `activity_log` line (append-only) with the company and the external id.

Out of scope: per-company origins and CORS, `frame-ancestors`, embed config (phase 2); streaming with the token (phase 3); the widget; revoke endpoint; guest mode; scopes.

## Tasks

- [x] T1 (S5, S6) Port, record and store: `EndUserTokenRecord`, `EndUserTokenMinter`, store methods, in-memory store and contract suite. Route: inline. Commit: - (uncommitted). Evidence: RED (2 contract tests failing, `saveEndUserToken` missing), GREEN ports 67 passing.
- [x] T2 (S6) Migration 0015 `end_user_tokens` and the Postgres store passing the contract suite. Route: inline. Commit: - (uncommitted). Evidence: RED (2 failing on PGlite), GREEN adapters-persistence 68 passing, 1 skipped (needs Docker, existing); the table-catalog test lists the new platform table; tsc and eslint clean. Verified on PGlite only.
- [x] T3 (S5, S6) `NodeEndUserTokenMinter` and the `mintEndUserToken` use case with validation and audit line. Route: inline. Commit: - (uncommitted). Evidence: RED (2 test files failing, modules missing), GREEN adapters-crypto + application 196 passing; eslint and tsc clean. The random-token helper moved out of the API-key minter so both share it (behavior unchanged, its tests pass).
- [x] T4 (S1, S4) `POST /api/v1/end-user-tokens` for company keys only. Route: inline. Commit: - (uncommitted). Evidence: RED (13 of 15 new API tests failing), GREEN API 139 passing. Body `{ "end_user": { "external_id", "attributes" } }`; 201 `{ data: { token, kind, external_id, expires_at }, meta }` with `Cache-Control: no-store`; no credential 401, shared console key 404, end-user token 404. Wired in `consoleDeps` (compose).
- [x] T5 (S2, S3, S7) Authenticate end-user tokens, allow-list their routes, force ownership by `end_user_id`. Route: inline. Commit: - (uncommitted). Evidence: same run as T4. Wrong, expired (at the exact expiry moment), revoked, and suspended-company tokens give an identical 401 body. Routes allowed: POST conversations, GET and POST messages, GET run, POST cancel, GET approvals, GET events. Everything else is 404.
- [x] T6 (S4) Security matrix tests and the repository checks. Evidence: full suite 744 passed, 8 skipped (existing, need Docker); eslint, prettier (changed files), tsc for root and every package, depcruise all clean. `pnpm` is not on this machine's PATH, so the `check` steps were run one by one with `node_modules/.bin`. Independent verifier: see L4.

- [x] T7 (S2, G2) `GET /conversations` for a person: `listByEndUser` in the repository port, the in-memory fake and Postgres (sharing one query with `listByUser`), plus the route. Route: inline. Commit: - (uncommitted). Evidence: RED (repository contract test failing, `listByEndUser` missing; 2 API tests failing with 404), GREEN full suite 748 passed, 8 skipped (existing); eslint, tsc for every package and depcruise clean. The list is the person's own threads (same company, same `end_user_id`), most recently active first, in the console list's shape; threads of other people, other companies, console users or naming no person never appear. Not verified by the independent verifier (it ran before this slice) and Postgres only on PGlite.

Known gaps (not built, on purpose):

- G1. CHANGED by the user on 2026-12-16 (L7): "Cualquier persona del chat" can decide the approvals of their own run. `POST /runs/:id/approvals` now works with an end-user token for that person's own runs (another person's run is 404; `x-user-id` with the token is 401); the decision is recorded as `end_user:<external_id>`. The company key can still decide any approval of its runs.
- G2. A person can list their conversations (T7) but cannot rename or delete one: those routes stay 404 for an end-user token. The list is not paginated, like the console's.
- G3. No `Idempotency-Key` deduplication (A2) and no revoke endpoint (the store can revoke; nothing calls it).
- G4. No per-token or per-tenant rate limit yet (ADR 0010 point 8). The company's own `limits.rpm` is not applied to end-user calls.
- G5. `end_user_tokens` has no RLS (A3), consistent with every console table today.

## Log

- L1 (2026-12-15) User: "Sí, fase 1". Earlier: "quiero que soporte ambos, pero quiero hacerle fuerza a saber quien es primero".
- L2 The Engram mirror `odd/end-user-tokens/tasks` is PENDING: the first `mem_save` was blocked by the auto-mode classifier (a hook rewrites that call). This file is the source of truth until it is saved.
- L6 Independent verifier for T7: S2 and S4 met, baseline comparison identical (console user list, company key, shared key, no auth, bogus `eu_`), 16 lookalike external ids (case, spaces, `%`, `_`, unicode, SQL text) listed only their own threads, SQL column is a fixed two-name union with bound values. One blocker, reproduced by me: `GET /conversations` with an end-user token plus `x-user-id` answered 200 (every other route answers 401). Fixed by calling `callerOf` in the person branch; the existing "never carries a console user" test now covers POST, the list and messages (RED 200, GREEN 401). API suite 141 passing, eslint and tsc clean. Advisory: the Postgres lookalike probe ran on the in-memory store, Postgres rests on bound `=` and the PGlite contract test.
- L5 (2026-12-15) User, asked who approves sensitive actions (decision 3): "Solo la empresa". Not recorded in `ai/app-logic/phases-and-decisions.md` (rule 11: only on the user's explicit request).
- L4 Independent verifier (high risk, item 2): S1 to S7 met, no blockers, about 190 probes (path tricks, methods, cross-person, cross-company, body injection, 401 equality, validation) in a scratch copy. Not done by it: Postgres storage check, a request-by-request baseline comparison (existing behavior rests on the existing suite, which passes). Advisories, none fixed: `x-user-id` is ignored on the mint route (every other company-key route answers 401); a whitespace-only `external_id` is accepted; the allow-list matches the raw URL while Fastify routes on the decoded one (fails closed today, a risk if route matching changes).
- L3 A combined `git commit` command was denied by the permission layer. Nothing is committed on `feat/embed-end-user-tokens`; ADR 0011 and its index row are also uncommitted.
- L7 (2026-12-16) User, asked who should see Aprobar/Rechazar inside the embedded chat: "Cualquier persona del chat" (replaces L5 "Solo la empresa"). Tests: `apps/api/src/end-user-approvals.test.ts` (RED 3 failing with 404, GREEN 6); the old "cannot decide an approval: only the company does" test was removed. Risk: item 2 (security: who may authorize sensitive actions). No independent verifier run for this slice.
