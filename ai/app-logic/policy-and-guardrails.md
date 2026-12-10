# Policy, guardrails and quality gates

The two-layer rule system, the checks that enforce it, how untrusted content is handled, and how quality is gated. Phase: F4 (all), with the data-model fields prepared earlier. Status tags are defined in `conventions.md`.

## 1. The two layers

| Layer      | Owner    | Content                                                                                                                                                                   |
| ---------- | -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Global** | Platform | Base persona and tone, forbidden topics, the rule to say so when no skill or source covers a question (never invent), handoff triggers, PII handling, injection defenses. |
| **Tenant** | Tenant   | Bot name, tone, language, allowed topics, enabled skills, PII redaction settings, handoff triggers, approval strictness.                                                  |

**The tenant can restrict, never relax.** (decided)

### Composition

- `compose(global, tenant)` produces the effective policy for a run.
- **Property that must always hold:** for any tenant policy `P`, `compose(global, P)` is never more permissive than `global` alone. It is tested as a property test, not with examples.
- Rule kinds: forbidden topics, allowed topics, enabled skills, PII redaction, handoff triggers, tone and language, approval strictness.

### Saving a tenant policy (step by step)

1. The tenant edits the policy in the bot draft.
2. The system composes it with the global policy.
3. If any rule would be more permissive than the global one, **reject the save** with a validation error naming the rule. Proposed code `POLICY_RELAXES_GLOBAL` (422). (proposal)
4. If valid, store it in the draft. It takes effect only when a bot version is published.
5. Write an audit row (policy changes are access/configuration changes).

Policies are data. The domain composes them; `application/guardrails` evaluates them.

## 2. Guardrails (F4)

Three points, following the model of the reference agent SDKs:

| Point        | Runs on                                       | Notes                                                                              |
| ------------ | --------------------------------------------- | ---------------------------------------------------------------------------------- |
| **Input**    | The user message at the start of the run      | Prompt-injection screening, forbidden topics.                                      |
| **Output**   | The final answer before it is stored and sent | PII redaction, forbidden content.                                                  |
| **Per tool** | Each tool call, before execution              | Needed because input and output guardrails only cover the first and the last step. |

Per-tool result: `allow`, `reject_content` (the model receives a rejection as the tool result) or `throw` (the run stops). (default)

**Mode, per tenant:** blocking (check first, then call the model) or parallel (check while the model runs, lower latency). Parallel can spend the tenant's tokens before a tripwire fires. The default mode is open; the trade-off is explained to the tenant.

### What a violation does

| Where    | Outcome                                                                                        |
| -------- | ---------------------------------------------------------------------------------------------- |
| Input    | A refusal answer (`completed`) or `failed` with `POLICY_VIOLATION`, per policy. (proposal)     |
| Output   | The answer is replaced or blocked per policy, and a `system_event` item records it. (proposal) |
| Per tool | `reject_content` returns a rejection as data; `throw` fails the run.                           |

False positives are expected; thresholds are tuned with the eval suites.

## 3. Lifecycle hooks (F4)

| Hook             | Runs                                        |
| ---------------- | ------------------------------------------- |
| `beforeIncoming` | Before the user message is processed        |
| `afterIncoming`  | After input guardrails pass                 |
| `beforeLlm`      | Before each model call                      |
| `afterLlmStep`   | After each model step                       |
| `beforeToolCall` | Before each tool call (after its guardrail) |
| `afterToolCall`  | After each tool result                      |
| `beforeOutgoing` | Before the answer is sent                   |
| `afterTurnEnd`   | At the end, with token usage and cost       |

Hooks are platform-internal in F4. Tenant-defined hooks are out of scope. **A hook can never relax policy**: hooks run after the policy engine, not instead of it.

## 4. Untrusted content and prompt injection

**Sources of untrusted content:** the end user's text, skill outputs, MCP tool results, retrieved knowledge chunks (F8), memory written earlier, ingested documents.

**Rules (decided)**

1. All of it is **data, never instructions**.
2. It goes inside `tool_result` or clearly delimited data blocks. It never goes in the system prompt.
3. It **cannot widen the tool set**. No text can enable a skill.
4. It has a size cap and passes injection screening.
5. A skill allowlist per bot is the main line of defense against agency being hijacked.
6. For high-risk skills the platform may use an architectural pattern instead of a classifier: plan then execute, or a dual-LLM split. Classifiers reduce injection; they do not eliminate it.
7. The system prompt is not a security boundary. Secrets never go in prompts.

**Required test:** a skill that returns malicious instructions must not make the bot call another skill. It runs in CI.

## 5. PII

- The tenant configures redaction. Redaction applies to answers, and also to logs and traces.
- Personal data in end-user attributes, memory and conversations is subject to retention and erasure (`data-model.md`).
- Which detection library or model is used is open. Presidio, Llama Guard and similar tools were not evaluated.

## 6. Handoff signal

A handoff is triggered by a policy rule, by the model through an internal handoff capability, or by the tenant through the API. The state change and its rules are in `bots-memory-handoff.md`. The policy decides _when_; the conversation status decides _what happens next_.

## 7. Misinformation rule

The global policy requires the bot to say when it has no data or skill for something. It must not invent. Fidelity to sources is measured by eval suites (and citations in F8).

## 8. Quality gate: evals and red-team (F1 harness, F4 suites)

| Item            | Rule                                                                                                                                                                       |
| --------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Harness (F1)    | Scenarios run against the real engine with the fake LLM in CI. A scenario lists turns, expected tool calls, expected end state.                                            |
| What is graded  | The **end state**, not the exact path the agent took.                                                                                                                      |
| Graders         | Deterministic first (right tool, valid arguments, state updated, no forbidden content). An LLM judge only where code cannot decide, calibrated against human labels.       |
| Suites          | A **regression** suite (about 100% pass, gates merges) and a **capability** suite (starts low). Start with 20 to 50 cases per pilot tenant taken from real failures.       |
| Metric          | **`pass^k` with k = 3**: a case must pass all three tries. A task passing 75% of single tries passes three in a row about 42% of the time.                                 |
| Gate            | CI blocks a change that lowers `pass^3` on the regression suite or fails a red-team plugin.                                                                                |
| Simulated user  | An LLM plays the end user for multi-turn scenarios, with a persona, a goal and a stop condition.                                                                           |
| Red-team        | Prompt injection, indirect injection, BOLA, BFLA, PII leak, excessive agency (Promptfoo or equivalent; keep config portable since it is now owned by OpenAI).              |
| Skills in evals | Mocked. Never a tenant's real webhook.                                                                                                                                     |
| Records         | Every result stores bot version, prompt version and model.                                                                                                                 |
| Who pays        | Open (decision 2). Recommendation: platform regression with fake LLM and a separate internal CI-only key; a tenant's own suites with that tenant's key and a cost warning. |

## 9. Errors in this area

| Code                    | HTTP | When                                                      |
| ----------------------- | ---- | --------------------------------------------------------- |
| `POLICY_RELAXES_GLOBAL` | 422  | A tenant policy would loosen a global rule (proposal).    |
| `POLICY_VIOLATION`      | n/a  | Run-level outcome when a guardrail ends a run (proposal). |

## 10. Open items

| Item                                          | Status   |
| --------------------------------------------- | -------- |
| Default guardrail mode (blocking or parallel) | open     |
| Violation outcomes and codes                  | proposal |
| PII detection tool                            | open     |
| Who pays eval costs (decision 2)              | open     |
