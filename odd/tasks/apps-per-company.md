# Apps per company (module "Conexión" / Integraciones)

Objective: store per app, in the backend, what the console keeps today only in the browser (`chat-bot-frontend/src/lib/appgraph.ts`): the app, its keys, its AI, rules, knowledge and skills (each skill with its rule).
Branch: `feat/apps-per-company`. Delivery: one short commit at the end of all the steps (user: "Hagamos solo un commit corto al final"); the human commits (`ai/commits.md`), the agent proposes the message. Test runner: `node_modules/.bin/vitest run` (`pnpm` is not on PATH).

## Specs

- S1. "lo que necesito es poder guardar estos datos ya que todo esto se esta guardando en el navegador, la conexion con tu app, conocimiento, tus IAs integradas tus Skills y tus reglas configuradas, para que deben guardadas para cada cliente."
- S2. "El cliente puede conectar varias app, crear varias skills que son las habilidades para cada app (Lo que Musk puede hacer en tu app cuando alguien se lo pide en el chat.), conectar tu agente de IA, la reglas y conocimiento (contexto de tu negocio u app) tambien se debe guardar por cliente."
- S3. "Importate mencionar que cada sckill puede tener una regla."
- S4. A skill belongs to one app only: "Solo a una app". "un company, puede tener varias app, por ahora no se hablan entre ellas ni se cruzan skills".
- S5. Option B: the app is its own entity and has many keys (test and production); revoking a key keeps the app. User: "Sí, vamos con la B".

Plan (agreed): 1 model and migration, 2 API, 3 runtime resolves key → app → app config, 4 frontend store to API, 5 real "Probar conexión", 6 upload browser data on first login.

Assumptions (proposal, to confirm):

- A1. `apps` is a platform-level console table like `api_keys` and `skills` (company_id, no RLS), per `0002_console.sql` and `0016`.
- A2. Backfill: every non-revoked key becomes an app with the SAME id as the key and the key's label as name, because the frontend keys `appgraph` by key id today (step 6 then needs no id mapping). Revoked keys keep `app_id` NULL.
- A3. Existing skills go to the company's oldest active key's app; a company with skills and no active key gets one app named "Mi app".
- A4. `app_id` stays nullable in step 1 so the current create paths keep working; a later migration makes it NOT NULL once `createKey`/`createSkill` require an app (step 2).
- A6. `config.ai` accepts only a known provider or `null`. The console's "musk" engine (the platform answering with its own model) is refused: hard rule 1 forbids a platform key fallback. Open: confirm with the team what "Musk" as engine means.
- A7. Knowledge has no backend store yet (the sources live in the console), so an app keeps only the ids of the sources it uses.
- A5. The rule of a skill = existing `confirm` + `access` (read/write covers "solo lectura") + new free text `rule` (the frontend's `extra`).

## Tasks

- [x] T1 (S2, S4, S5) Migration 0020: `apps` table, `api_keys.app_id`, `skills.app_id` (composite FK to the same company's app), `skills.rule`, backfill A2/A3. Route: inline. Risk: item 1 (migration over existing data). Commit: - (uncommitted, human commits). Evidence: RED 3 migration tests + catalog test failing; GREEN after fixing two fixture parameter types.
- [x] T2 (S2, S5) `AppRecord` and `listApps`/`getApp`/`saveApp` in `ConsoleStore` (in-memory, Postgres, contract); `appId` on `ApiKeyRecord`. Route: inline. Evidence: RED 3 contract tests x2 stores; GREEN.
- [x] T3 (S3, S4) `appId` and `rule` on `SkillRecord` (in-memory, Postgres, contract). Route: inline. Evidence: RED 1 contract test x2; GREEN.
- [x] T4 (step 1) Checks: full suite 848 passed, 8 skipped (need Docker); tsc root and every package, eslint, prettier on changed files, depcruise all clean. Independent verifier: no blockers for S1-S5; one divergence (in-memory `saveApp` let another company rename an app) fixed test-first, plus regression tests (second run is a no-op, empty database writes no audit line, tie on created_at goes to the lower id). Suite after fixes: 147 focused tests passed.

- [x] T5 (S1, S2) `AppConfig` on the app (`ai`, `know`, `rules`, `skills`, `rulesSet`, `sources`, `layout`), the same shape as the console's `appgraph` `Saved`; column `apps.config jsonb`. Route: inline. Evidence: contract tests extended, GREEN.
- [x] T6 (S2, S5) Use cases `listApps`, `getApp`, `createApp`, `updateApp` (validated config, 404 across companies, audit line). Route: inline. Evidence: RED 17 tests (`apps.test.ts`), GREEN.
- [x] T7 (S3, S4) `createKey` and `createSkill` take `appId` (404 for another company's app); `createSkill`/`updateSkill` take `rule` (empty removes it, a change bumps the version); `listSkills` filters by app. Route: inline. Evidence: same RED/GREEN run.
- [x] T8 (S2-S5) Routes `GET/POST /apps`, `GET/PATCH /apps/{id}`, `app_id` on `POST /keys` and `POST /skills`, `rule` on skills, `GET /skills?app_id=`; `app_id` and `rule` in the public key and skill objects; `docs/api-reference.md`. Route: inline. Evidence: RED 3 route tests, GREEN 40.
- [x] T9 (step 2) Checks: full suite 873 passed, 8 skipped (need Docker); tsc root and every package, eslint, prettier (whole repo), depcruise clean.

- [x] T10 (S2, S5) Step 3a: the key's app travels with the thread. `authenticate` keeps `key.appId`; `POST /conversations` stores it (`Conversation.appId`, migration 0021 `conversations.app_id`); a console user may name one of their company's apps (`app_id`, 404 otherwise); a company key reaches only threads of its own app (404). `CompanyOfRun` returns `appId`. Route: inline. Risk: item 2 (authentication path). Evidence: RED 3 API tests + contract + companyOf, GREEN.
- [x] T11 (S3, S4) Step 3b: run tools offer only the app's skills (none when `config.skills` is false or the app is gone), each with its `rule` appended to the description; the executor refuses a skill of another app. Route: inline. Evidence: RED 3, GREEN 48.
- [x] T12 (S2) Step 3c: BYOK uses the app's chosen provider; a provider the company has not connected is `LLM_NOT_CONFIGURED` naming both. Route: inline. Evidence: RED 1, GREEN 18.
- [x] T13 (step 3) Checks: full suite 884 passed, 8 skipped; tsc, eslint, prettier, depcruise clean. Independent verifier: one blocker (a non-uuid `app_id` from a console user was a 500 on Postgres), fixed test-first in the store and the route; full suite 887 passed. Note: an end-user token can read a thread a company key opened for the same person in another app (same company and person); confirm with the team.
- [ ] T14 (S1) App and company rules into the prompt. Blocked: the company rules (`companies.rules`) never reach the prompt today; product decision pending.

## Log

- L1 (2026-12-16, user, verbatim): "Bien, lo que necesito es poder guardar estos datos ya que todo esto se esta guardando en el navegador, la conexion con tu app, conocimiento, tus IAs integradas tus Skills y tus reglas configuradas, para que deben guardadas para cada cliente. El cliente puede conectar varias app, crear varias skills que son las habilidades para cada app (Lo que Musk puede hacer en tu app cuando alguien se lo pide en el chat.), conectar tu agente de IA, la reglas y conocimiento (contexto de tu negocio u app) tambien se debe guardar por cliente. El diseño ya esta actualizado, nosotros vamos a trabajar en el modulo "Conexion" (integracion) La idea es guardar todos estos datos por cliente, cada cliente puede tener varias app, es decir conectar varias integraciones que tiene diferente contexto, reglas, skills.... y demas. Importate mencionar que cada sckill puede tener una regla. dame un plan"
- L2 (2026-12-16, user): "Solo a una app"; "un company, puede tener varias app, por ahora no se hablan entre ellas ni se cruzan skills"; "Sí, vamos con la B"; "Sí, arranca" (start step 1).
- L3 Step 1 implemented on `feat/apps-per-company`, uncommitted. Slug stays unique per company (`UNIQUE(company_id, slug)`), not per app: not asked. Verification done. Native review is due (high risk) and runs on the human's work-unit commit with `--committed-only`: the working tree also holds an unrelated `pnpm-lock.yaml` change. Next: human commits step 1; then step 2 (API). Note for step 2: a skill update that omits `rule` clears it; update paths must spread the current record.
- L4 (2026-12-16, user, verbatim): "Hagamos solo un commit corto al final"; "Sigue con el paso 2".
- L5 Step 2 done: app config, use cases, routes, docs. Engram mirror pending (session bound to another project). Next: step 3, the run resolves key -> app -> that app's AI, rules and skills.

- L6 (2026-12-16, user): "Sí, sigue" (step 3). Map: the key identity was dropped at the HTTP edge; company rules are stored but never injected into the prompt. MCP skills (synced, no app) are not offered in an app's thread.
