# Testing

How this app is tested and which tests are mandatory. General practice is in `../rules.md` (rule 6) and `../engineering.md`; this file adds what is specific here. Per-phase "done when" criteria are in `phases-and-decisions.md`. Status tags are defined in `conventions.md`.

## 1. Principles

- **Test first when a test is possible.** One failing test per requested rule, then the implementation. For every existing command, route or option a change touches, add one test pinning its previous behavior.
- **Go through the public interface** and assert every observable effect of a rule: output, status, persisted data.
- **Deterministic.** No real clock, randomness, network, LLM or tenant webhook. Time and ids come from the `Clock` and `IdGenerator` fakes.
- **Scratch state** (temporary directories, caches) lives outside the worktree.
- **Update the docs and help text** in the same change when behavior changes.

## 2. Layers

| Layer                   | What is tested                                            | Uses                                                       |
| ----------------------- | --------------------------------------------------------- | ---------------------------------------------------------- |
| `domain`                | State machines, composition, naming rules, invariants     | Plain Vitest, table-driven, property tests. No mocks.      |
| `application`           | Use cases and the run engine                              | Fakes from `@chatbot/ports/testing` and `FakeLlmProvider`. |
| Ports (contract suites) | Every adapter, including the fakes, passes the same suite | `@chatbot/ports/testing` factories.                        |
| Adapters                | Real Postgres, Redis, crypto, egress                      | `pnpm infra:up`. Integration tests.                        |
| API                     | Envelope, auth, scope, idempotency, SSE                   | Fastify injection against the composition with fakes.      |
| Evals                   | Behavior of conversations end to end                      | `packages/evals` with the fake LLM and mock skills.        |
| Red-team                | Adversarial behavior                                      | Promptfoo or equivalent in CI.                             |

## 3. Minimum cases for every sensitive flow (decided, standard section 11)

1. A user cannot read another user's data.
2. A user cannot create records on resources that are not theirs.
3. A token of one audience cannot reach another audience's routes.
4. A disabled or out-of-plan resource answers with the right code.
5. Success and validation errors share the envelope.
6. Every security rule of the flow: attempt cap, expiry, reuse, uniform answer for a nonexistent identifier.

Pure functions extracted from business logic are tested in isolation, without HTTP. If that is not possible, they are in the wrong place.

## 4. Mandatory tests by area

| Area              | Tests that must exist                                                                                                                                                                                                           | Phase |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----- |
| Run state machine | Every legal and illegal transition (table-driven).                                                                                                                                                                              | F1    |
| Run engine        | Plain answer; one tool; chained tools; tool failure; step limit; requires approval; **worker killed after step 2 resumes at step 3 without repeating an effect**.                                                               | F1    |
| Events            | Replay in order by id; resume with `Last-Event-ID` loses nothing; 204 with no active stream; disconnect does not cancel; cancel persists the partial message.                                                                   | F1/F5 |
| Queue             | Enqueue idempotent by run id; a job interrupted by a crash is retried and completes.                                                                                                                                            | F1    |
| Tracing           | Each run produces a trace with the three span kinds.                                                                                                                                                                            | F1    |
| Redaction         | Full conversation with every secret type present: zero key patterns in logs and spans.                                                                                                                                          | F1/F2 |
| Isolation (RLS)   | Tenant A cannot read, update or infer tenant B rows, including unique-key collisions. **Catalog test:** any tenant table without ENABLE, FORCE and a policy fails CI.                                                           | F2    |
| Crypto            | Round trip; tamper with ciphertext, tag or AAD fails; a credential encrypted for tenant A cannot decrypt for tenant B; the local provider refuses production.                                                                   | F2    |
| Credentials       | Invalid key gives a tenant-fault code; a failed replacement keeps the old key; rotation does not interrupt a run; every outcome maps to its code.                                                                               | F2    |
| Authentication    | Wrong signature, unknown key id and revoked credential give the same answer; a signature older than the window is rejected; previous secret valid in grace and invalid after; attempt limit applies.                            | F2    |
| End-user tokens   | Expired, revoked and wrong tokens give the same answer; a token cannot reach tenant-system routes; cross-tenant and cross-user access return 404; replay of the minting call with the same `Idempotency-Key` creates one token. | F2    |
| Audit             | Each audited action writes a row; the app role cannot update or delete audit rows; a migration or command writes a row with its executor.                                                                                       | F2    |
| Capabilities      | A bot configuration the model cannot run is rejected at configuration time.                                                                                                                                                     | F2    |
| Cost              | Each turn stores usage and cost with `pricing.version`.                                                                                                                                                                         | F2    |
| Skills            | Timeout gives `skill.error.timeout` and the run continues; 3xx, 4xx, oversize body and schema violations behave as specified; retry only on timeout, drop and 5xx for idempotent skills.                                        | F3    |
| Egress            | `169.254.169.254`, `127.0.0.1`, private ranges, `::ffff:127.0.0.1`, a rebinding domain and a redirect to an internal host are all refused.                                                                                      | F3    |
| Signing           | Known vectors; replay older than 5 minutes rejected; rotation signs with both secrets.                                                                                                                                          | F3    |
| Approvals         | A call needing approval pauses the run; only a valid approval used once resumes it; a replay fails; a mismatch fails; policy is re-evaluated on resume; fail closed on unreadable arguments.                                    | F3    |
| Names and schemas | Sanitization and collision rejection; strict-schema rules reject non-conforming schemas.                                                                                                                                        | F3    |
| Policy            | **Property test:** `compose(global, P)` is never more permissive than `global`; saving a relaxing policy is rejected.                                                                                                           | F4    |
| Injection         | A skill returning malicious instructions does not trigger another skill; retrieved text cannot widen the tool set.                                                                                                              | F4    |
| Guardrails        | Input, output and per-tool results behave per policy; blocking and parallel modes.                                                                                                                                              | F4    |
| Gate              | CI fails when `pass^3` drops on the regression suite or a red-team plugin fails.                                                                                                                                                | F4    |
| API contract      | Envelope on every route; every error code; 404 (not 403) outside scope; `501 NOT_IMPLEMENTED` for declared routes; request id present even on a routing 404; OpenAPI matches the runtime.                                       | F2/F5 |
| Idempotency       | Same key, same parameters: one effect, no second LLM call; different parameters: error; no personal data stored.                                                                                                                | F5    |
| Webhooks          | Retry schedule, 410 disables, throttling honors `Retry-After`, inbound signature verification.                                                                                                                                  | F5    |
| SDK               | Signs requests; verifies webhooks; resumes SSE; an outside developer integrates a two-skill bot using only the docs.                                                                                                            | F5    |
| Bots              | Publishing v2 does not change open conversations on v1; rollback within a minute; stable variant assignment.                                                                                                                    | F6    |
| Handoff           | In `human` status a message never reaches the model; return to bot works; context is capped.                                                                                                                                    | F6    |
| Memory            | Scopes reset as specified; provenance recorded; `config/secret` never reaches the model.                                                                                                                                        | F6    |
| MCP               | A changed tool list exposes nothing until re-approved; a `resource_metadata` pointing to an internal IP is blocked; OAuth requirements enforced.                                                                                | F7    |
| Knowledge base    | Answers cite sources; no cross-tenant chunk; deleting a document removes it; fidelity suite.                                                                                                                                    | F8    |
| Production        | Load test with a noisy tenant; erasure removes all of a user's data; DR drill meets its objectives.                                                                                                                             | F9    |

## 5. Evals

See `policy-and-guardrails.md` section 8: end-state grading, deterministic graders first, regression and capability suites, `pass^3`, simulated user, red-team, mocked skills, recorded versions.

## 6. Differential check for changes to shared code

When a change touches code that other commands or routes also use (options, parsers, helpers, validation), run each of those against the previous code and the new code with the new input, compare status, body and exit code, and fix any difference nobody asked for. The previous code is a copy of the base commit in a temporary directory, never committed.

## 7. Commands

`pnpm test` (all projects), `pnpm check` (everything CI runs). Integration tests need `pnpm infra:up`. A change is never reported done without `pnpm check` passing and the result read.
