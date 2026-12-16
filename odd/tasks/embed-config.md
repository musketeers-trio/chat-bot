# Embed configuration and per-company origins (embeddable widget, phases 1b and 2)

Objective: each company stores its embed configuration (allowed origins, theme, greeting) and the end-user routes answer CORS only to that company's origins; the iframe page can read the origins to build `frame-ancestors`. Items 1 and 2 of the list the user accepted for "ver el embebido en SOS" (ADR 0011, points 8 and 10).
Branch: `feat/embed-end-user-tokens` (same uncommitted tree as `end-user-tokens.md`). Delivery: ask-on-risk, nothing committed by the agent. Test runner: `pnpm test` (Vitest); `pnpm` is not on PATH, use `node_modules/.bin`.

## Specs

- S1. "Configuración de embed por empresa (backend): una tabla con los orígenes permitidos, el alias del bot, el tema y el saludo, con row-level security y registro de auditoría."
- S2. "Seguridad del iframe (backend): la cabecera `Content-Security-Policy: frame-ancestors` con los orígenes de la empresa. CORS limitado a esos orígenes en las rutas de la persona. Tests de origen no permitido, token vencido y acceso entre empresas."
- S3. ADR 0011, point 8: "A global allow-list is not used" for the end-user routes.

Assumptions (proposal, to confirm):

- A1. The table is platform-level like `api_keys`/`end_user_tokens` (company id, no RLS), as in `end-user-tokens.md` A3: every console table works this way and the origin lookup runs before any tenant is known. S1 asks for RLS; flagged, not built.
- A2. "Alias del bot" is left out: bots, versions and aliases are F6 and do not exist in the code. The table gets that column when they do.
- A3. The audit row is the existing append-only `activity_log` line (`note`), like `saveRules`.
- A4. `frame-ancestors` is a response header of the `/embed` page, which belongs to the frontend (ADR 0011, point 3), not to this API. The backend gives the frontend what it needs: `GET /api/v1/embed/companies/:id` (shared console key only) returns `allowed_origins`, `theme`, `greeting`. The header itself is the frontend's task (phase 3).
- A5. Origins: `https://host[:port]` only, lowercase, no path, query, fragment, credentials or wildcard; `http://` only for `localhost` and `127.0.0.1` and only when local URLs are allowed (development). At most 20. Anything else is 422 on `allowed_origins`.
- A6. CORS: the existing `CORS_ORIGINS` list is the platform's own consoles and stays. For `end_user` calls the response carries `Access-Control-Allow-Origin` only when the origin is in that company's list. A preflight (no credentials) and a 401 are answered for an origin that ANY approved company lists, since the company is not known yet; they reveal nothing but "this origin is registered".
- A7. A request from a disallowed origin is not rejected server-side: CORS is enforced by the browser, and a server-to-server caller sends no `Origin`. Not a boundary, only the browser's.

Out of scope: the `/embed` page and its header, the loader, the SDK helper, alias, rate limits, signature scheme.

## Tasks

- [x] T1 (S1) Port, record, in-memory store, contract suite, migration 0016, Postgres store. Route: inline. Commit: - (uncommitted). Evidence: RED (3 contract tests failing, methods missing), GREEN ports 71, adapters-persistence 72 passing (PGlite; exact-match lookalikes `https://APP...`, `.evil.test`, other port/scheme, unapproved company all false); the table-catalog test lists `embed_configs`.
- [x] T2 (S1) `normalizeOrigin`, `getEmbedConfig`, `saveEmbedConfig`, `embedConfigOfCompany`, `originAllowedFor`, with an audit line that names no origin. Route: inline. Commit: - (uncommitted). Evidence: RED (module missing), GREEN 48 tests. `application` has no DOM types, so origins are parsed with a strict regex, not `URL`; a default port is dropped to match the browser's `Origin` header.
- [x] T3 (S1, S2) Routes `GET`/`PUT /company/embed` (console users only; a company key, platform staff and a person's token get 404), `GET /embed/companies/:id` (shared key only), public mappers. `allowLocalOrigins` wired from `egressAllowLocal` in compose. Route: inline. Commit: - (uncommitted). Evidence: RED (8 of 13 new API tests failing), GREEN API 154 passing.
- [x] T4 (S2, S3) Per-company CORS and preflight (A6). Route: inline. Commit: - (uncommitted). Evidence: same run as T3. Preflight answered for an origin an approved company lists; a person's token gets CORS only from ITS company's origins; a 401 is readable from a listed origin; a suspended company's origins stop at once; CORS_ORIGINS behaviour unchanged; company key and shared key never get CORS for a company's origin.
- [x] T5 (checks) Full suite 815 passed, 8 skipped (existing, need Docker); eslint and prettier on changed files, tsc for root, ports, application, adapters-persistence and api, and depcruise all clean. `pnpm` is not on PATH: run with `node_modules/.bin`.
- [x] T6 Independent verifier (high risk, item 2: origins and CORS). No blockers; S1, S2, S3 hold (see L4).

## Log

- L1 (2026-12-15) User: "Sí, empieza por la 1 y la 2" (pieces 1 and 2 of: "1. Configuración de embed por empresa (backend)... 2. Seguridad del iframe (backend)...").
- L2 The Engram mirror `odd/embed-config/tasks` is not saved yet (same blocker as `end-user-tokens.md` L2).
- L3 Risk: item 2 (security: origin allow-list and CORS) and item 1-lite (new table, forward-only migration). Verifier pending.
- L4 Independent verifier: no blockers. It read the diff and ran the suite (815 passed, 8 skipped) and a scratch copy of the origin regex (wildcards, userinfo, trailing dot, newline, IDN, IP forms, odd ports all rejected; default ports dropped; punycode accepted). Not run by it: a live Postgres or HTTP probe (routes and SQL were read, and rest on `embed-config.test.ts` and the PGlite contract test). Advisories, none fixed: (1) every preflight or 401 with an unlisted `Origin` costs one unauthenticated DB query, with no rate limit or cache in front (ADR 0010 point 8 rate limits are still open, G4 of `end-user-tokens.md`); (2) `Vary: Origin` is sent only when CORS is allowed, as before; (3) `https://a.b1` is accepted (last label only has to start with a letter), harmless because matching is exact; (4) a disallowed `Origin` is not rejected server-side (A7). Advisory 5 (does `originAllowedFor` check company status) is covered by `authenticate`, which already returns 401 for a token whose company is not approved, so that branch never runs for one.
