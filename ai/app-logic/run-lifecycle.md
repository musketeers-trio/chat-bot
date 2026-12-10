# Run lifecycle

The core of the app: how a message becomes a run, how the worker executes the agent loop, the run's state machine, events, streaming, cancel, crash recovery and context management. Phase: F1 (everything here except where marked), F4 (guardrail and hook points), F5 (public API shapes), F6 (async skills, memory).

Status tags are defined in `conventions.md`. Approvals are detailed in `skills-and-approvals.md`; the bot snapshot in `bots-memory-handoff.md`.

## 1. Concepts

| Concept      | Meaning                                                                                                                                         |
| ------------ | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| Conversation | A thread between one end user and one bot. Pinned to the bot version it started with. Carries a status (`bot`, `human`, `resolved`, `snoozed`). |
| Item         | One append-only entry of the conversation log. Provider-independent. Never rewritten.                                                           |
| Run          | One execution of the agent loop for one incoming message. The central aggregate.                                                                |
| Step         | One model call plus the tool calls it asked for. A run has one or more steps.                                                                   |
| Event        | A typed notification about a run with a sequential id. Feeds SSE and outbound webhooks.                                                         |

## 2. Items

| Item type           | Content                                                                                                |
| ------------------- | ------------------------------------------------------------------------------------------------------ |
| `user_message`      | What the end user said.                                                                                |
| `assistant_message` | A **list of typed parts** (text, card, options), not a string, so channels can degrade it later (F10). |
| `tool_call`         | The model's request: call id, skill name, arguments.                                                   |
| `tool_result`       | The outcome for that call id: data, or a `tool.error`. Always treated as data.                         |
| `reasoning`         | Opaque provider reasoning. Stored as is and replayed to the same provider.                             |
| `system_event`      | Platform notes in the log (handoff, approval decision, limit reached, compaction).                     |

The item log is our format. It is checked against both the OpenAI shape (`function_call`, `function_call_output`, joined by `call_id`) and the Anthropic shape (`tool_result` first, right after `tool_use`). (default, ADR 0005 is still Proposed)

## 3. Message intake (API side)

The request is `POST` messages on a conversation, by a tenant system or by an end-user token. Steps, in order:

1. The global request-id hook assigns or honors `X-Request-Id`.
2. Authenticate (`tenancy-and-auth.md`): derive audience, tenant, scopes.
3. Open the tenant transaction and set the tenant context.
4. Apply rate limits (key includes the tenant).
5. Validate the body with the contract schema. A bad body is `VALIDATION_FAILED` (422) with the failing fields in `details`.
6. Check the `Idempotency-Key`. A repeated key with the same parameters replays the stored response and creates nothing. A repeated key with different parameters is an error. (`api-contract.md`)
7. Resolve scope: the conversation must belong to the caller. Otherwise 404.
8. **Handoff gate:** if the conversation status is `human`, store the user message item, emit `conversation.message_received_during_handoff` (event name is a proposal), answer, and stop. No run is created. (`bots-memory-handoff.md`)
9. Store the `user_message` item.
10. Create the run in `queued`, stamped with the conversation's `bot_version_id`.
11. Enqueue the run with `jobId = runId`. Enqueueing twice is a no-op.
12. Commit and respond immediately with the run (id, status `queued`). The model is never called inside the request. (decided, ADR 0004)

The success code for creating a run is 202. (proposal, to freeze in the F5 contract review)

## 4. The worker loop (`executeRun`)

All logic lives in `application`. The BullMQ processor is a thin shell that calls it.

**Setup**

1. Load the run. If it is terminal, stop (a job may be delivered twice).
2. Move `queued` to `in_progress` (compare-and-set, so two workers cannot both take it). Emit `run.created` if not already emitted.
3. Load the pinned bot version: prompt, model and parameters, allowed skills with pinned versions, tenant policy, knowledge reference.
4. Load the effective policy: global composed with tenant, restrict-only.
5. Run `beforeIncoming` hooks and input guardrails on the user message (F4). A violation ends the run with the defined result (`policy-and-guardrails.md`).

**Each iteration (a step)**

6. Check the stop conditions (section 7). If one holds, finish accordingly.
7. Build the context (section 11): system prompt, tool definitions, memory, history, current message.
8. Run `beforeLlm` hooks. Emit `run.step.started`.
9. Resolve the tenant's LLM credential, decrypt in memory (`byok-and-llm.md` section 6).
10. Call `LlmProvider.stream`. Forward text as `message.delta` and tool-call fragments as `tool_call.delta`. Collect usage.
11. On finish, **persist the step and its items before acting on any tool call** (persist-then-act, section 9).
12. If the model returned a final answer with no tool calls: go to completion (step 17).
13. For each tool call, in the order returned (section 12 on parallelism):
    1. Emit `tool_call.ready`.
    2. Check the skill is in the bot's allowlist and the version is pinned. If not, return a `tool.error`.
    3. Run the per-tool guardrail (`allow`, `reject_content` or `throw`).
    4. Evaluate the approval policy. If approval is needed, store the pending approval, move the run to `requires_action`, emit `run.requires_action`, and **end this job** (the run resumes later, section 8).
    5. Execute through the `SkillExecutor` (`skills-and-approvals.md`).
    6. Store the `tool_result` item (data, or `tool.error`) and emit `tool.result` or `tool.error`.
14. Run `afterToolCall` hooks. Emit `run.step.completed` with the step's usage.
15. Record the step's usage and cost (`byok-and-llm.md` section 11).
16. Loop to step 6.

**Completion**

17. Run output guardrails and `beforeOutgoing` hooks on the answer. A rejection replaces or blocks the answer per policy.
18. Store the `assistant_message` item (typed parts).
19. Run `afterTurnEnd` hooks (receive usage and cost). Persist final usage. Close the trace.
20. Move the run to `completed`. Emit `usage`, `run.completed`, then the stream's final `done`.
21. Enqueue the outbound webhook for the tenant (`api-contract.md`).

## 5. State machine

```
queued -> in_progress -> requires_action <-> in_progress
                      -> completed | failed | cancelled
queued -> cancelled
requires_action -> cancelled | failed
```

| From              | To                | Trigger                                                             | Who          |
| ----------------- | ----------------- | ------------------------------------------------------------------- | ------------ |
| `queued`          | `in_progress`     | A worker takes the job (compare-and-set).                           | Worker       |
| `queued`          | `cancelled`       | Cancel before a worker starts.                                      | API          |
| `in_progress`     | `requires_action` | A tool call needs approval, or an MCP server needs input (F7).      | Worker       |
| `requires_action` | `in_progress`     | A valid approval decision (or provided input) is consumed.          | API + worker |
| `requires_action` | `cancelled`       | Cancel, or the approval expires (expiry policy open).               | API / system |
| `requires_action` | `failed`          | Approval cannot be honored (skill removed, policy now forbids).     | Worker       |
| `in_progress`     | `completed`       | Final answer produced and checked.                                  | Worker       |
| `in_progress`     | `failed`          | A stop condition with failure semantics, or an unrecoverable error. | Worker       |
| `in_progress`     | `cancelled`       | Cancel acknowledged at a safe point.                                | Worker       |

Terminal states (`completed`, `failed`, `cancelled`) have no outgoing transitions. An illegal transition returns an error value and never throws. The transition table is tested exhaustively. (decided)

## 6. Limits and defaults

| Limit                | Default                                                    | Status                 |
| -------------------- | ---------------------------------------------------------- | ---------------------- |
| `maxSteps`           | 10                                                         | proposal               |
| Total run timeout    | 120 s                                                      | proposal               |
| Token budget per run | Configurable per bot, capped by a global ceiling           | proposal               |
| Ceiling reference    | 5 minutes, the model-stream timeout seen in Copilot Studio | default                |
| Tool retries         | A cap per tool and a cap per run                           | proposal (values open) |
| Tools per turn       | Warn above about 20                                        | default                |

All limits are configurable per bot with a global ceiling the tenant cannot exceed.

## 7. Stop conditions and their outcomes

| Condition                                 | Run outcome                                                                                   |
| ----------------------------------------- | --------------------------------------------------------------------------------------------- |
| Final answer with no tool calls           | `completed`                                                                                   |
| `maxSteps` reached                        | `failed`, code `RUN_LIMIT_EXCEEDED`, `details.limit = "max_steps"` (proposal)                 |
| Total timeout reached                     | `failed`, code `RUN_LIMIT_EXCEEDED`, `details.limit = "timeout"` (proposal)                   |
| Token budget reached                      | `failed`, code `RUN_LIMIT_EXCEEDED`, `details.limit = "token_budget"` (proposal)              |
| Cancel requested                          | `cancelled` (section 10)                                                                      |
| Approval needed                           | `requires_action` (the job ends, the run waits)                                               |
| Input guardrail rejects                   | Per policy: `completed` with a refusal answer, or `failed` with `POLICY_VIOLATION` (proposal) |
| Tenant key missing, invalid, out of quota | `failed` with the code in `byok-and-llm.md` section 7                                         |
| Unrecoverable platform error              | `failed`, `INTERNAL_ERROR`                                                                    |

A failed run's error uses the standard error object (`code`, `message`, `details`) and also travels in the `error` event. When a run fails after producing partial text, the partial text is persisted.

## 8. Pause and resume (approvals)

1. The worker stores the pending approval (run, call id, skill, input hash, status, expiry) and moves the run to `requires_action`. It emits `run.requires_action` with what needs deciding.
2. The job ends. Nothing is held in memory.
3. The tenant system or end user (per skill policy) calls the approvals endpoint with the decision. The request must match the call id, tool and input hash. The approval is **consumed exactly once**, atomically.
4. The API moves the run to `in_progress` and enqueues the run again.
5. The worker reloads the run, **re-evaluates the policy** (it may have changed), and either executes the tool (approved) or returns a rejection as the `tool_result` (rejected).
6. The loop continues at the next step.

Effects that happened before the pause must be idempotent, because resume re-enters the loop (the LangGraph lesson). Detail: `skills-and-approvals.md`.

## 9. Crash recovery and idempotency

| Situation                                             | Behavior                                                                                                                                                                |
| ----------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Worker dies mid-run                                   | BullMQ marks the job stalled and another worker takes it. It reloads the run and continues from persisted state.                                                        |
| Job delivered twice                                   | Step 1 (terminal check) and compare-and-set make the second delivery a no-op or a continuation.                                                                         |
| Crash between the model call and a tool call          | The step and its items were persisted first. The tool call runs on resume, keyed by `runId + stepIndex + callId`.                                                       |
| Crash after a tool call but before storing its result | The tool call key makes the repeat safe for idempotent skills. Non-idempotent skills require approval or a tenant-side idempotency check using the stable `webhook-id`. |
| Client retries the POST                               | `Idempotency-Key` replays the stored response. No second run, no second LLM call.                                                                                       |
| Redis loses the event stream                          | Items and steps in Postgres are the source of truth. Events can be rebuilt for replay within the window.                                                                |

**Persist-then-act** (decided): the step intent is written before the side effect, with idempotency key `runId + stepIndex + callId`. A job may run twice, so nothing assumes exactly-once.

## 10. Cancel

1. The caller posts to the run's cancel endpoint. **Closing the connection never cancels.** (decided)
2. If the run is `queued`: move it to `cancelled`, remove the job, emit `run.cancelled`.
3. If `in_progress`: set a cancel flag. The worker checks it at safe points (before each step and between tool calls), stops generating, and persists the **partial message**.
4. If `requires_action`: move to `cancelled`, expire the pending approval.
5. Clear the active-stream marker only if it still points at this run.
6. Emit `run.cancelled`, then `done`.
7. Cancel on a terminal run is a no-op that returns the run.

## 11. Context building and window management

Order of the context sent to the model:

1. System prompt: platform global rules, then the tenant persona and restrictions (restrict-only).
2. Tool definitions: only the bot's allowlisted skills, in **stable order** (protects the provider's prompt cache), sanitized names, strict schemas.
3. Memory by scope (`bots-memory-handoff.md`), as data.
4. Retrieved knowledge (F8), as data with citations.
5. History: items in order, within budget.
6. The current user message.

Window management (F1, refined F6):

- The budget counts history **and** tool outputs.
- Tool outputs are capped (skill responses already cap at 64 KiB) and truncated with a notice when the budget demands.
- When the context exceeds the model's window minus a reserve, older items are pruned or compacted first (the `pruneMessages` and `responses.compact` pattern). Compaction records a `system_event` item. (strategy details are decided in an F1 ADR, open)

## 12. Parallel tool calls

The capability matrix says whether a model can return several calls in one step. If it does, the proposal is to execute them sequentially in the order returned until measurements justify parallelism, with a stable result order in the log. (proposal) Approvals are per call: one pending approval does not block independent calls that need none, but the run does not continue to the next step until all calls of the step are resolved.

## 13. Events

| Event                                          | When                                                                  | Key payload                           |
| ---------------------------------------------- | --------------------------------------------------------------------- | ------------------------------------- |
| `run.created`                                  | Run created                                                           | run id, bot version                   |
| `run.step.started`, `run.step.completed`       | Step boundaries                                                       | step index, usage on completion       |
| `message.delta`                                | A text fragment from the model                                        | text                                  |
| `tool_call.delta`                              | A fragment of a tool call                                             | call id, partial arguments            |
| `tool_call.ready`                              | A tool call is fully formed                                           | call id, skill, arguments             |
| `tool.result`                                  | A skill returned data                                                 | call id, summary                      |
| `tool.error`                                   | A skill failed (timeout, http, schema, rejected)                      | call id, named error                  |
| `run.requires_action`                          | Paused for approval or input                                          | what is needed, call id               |
| `usage`                                        | Token and cost report                                                 | tokens by type, cost, pricing version |
| `error`                                        | Failure                                                               | standard error object                 |
| `run.completed`, `run.failed`, `run.cancelled` | Terminal                                                              | final status                          |
| `conversation.handoff_requested`               | A handoff began                                                       | conversation id                       |
| `conversation.message_received_during_handoff` | A user message arrived while a human owns the conversation (proposal) | conversation id, item id              |

- Ids are **sequential per run**. Order is guaranteed per run, not globally.
- Events are published to a Redis stream. Items and steps are the durable record. Events are replayable for a retention window. (proposal: until the run ends plus 24 hours)
- Public payloads are defined in `contracts` and are immutable within a version.

## 14. Streaming (SSE)

1. The client opens the events endpoint for a run. Every event carries `id`, `event` and `data`.
2. The server replays from `Last-Event-ID` (or from the start), then follows live events.
3. If the connection drops, the client reconnects with `Last-Event-ID`. No event is lost within the retention window.
4. When there is no active stream for the run, the endpoint answers **204**. (default)
5. The last event is `done`.
6. Closing the connection does not stop generation. Stopping uses the cancel endpoint. (decided)
7. SSE error events carry the same error object as HTTP errors.

## 15. Failure handling summary

| Failure                      | Handling                                                                                                |
| ---------------------------- | ------------------------------------------------------------------------------------------------------- |
| LLM call fails               | Typed error, credential status updated, run `failed` with the matching code (`byok-and-llm.md`).        |
| Skill fails or times out     | `tool.error` returned to the model as data. Retry caps apply. The run continues.                        |
| Skill result violates schema | `skill.error.schema` as `tool.error`.                                                                   |
| Database error               | Job retried with bounded retries. After the cap, `failed` with `INTERNAL_ERROR`.                        |
| Redis unavailable            | Enqueue fails: the API returns `INTERNAL_ERROR` and creates no orphan run (the transaction rolls back). |
| Context too large            | Prune or compact. If still too large, `failed` with `RUN_LIMIT_EXCEEDED` (`token_budget`).              |

## 16. Open items

| Item                                          | Status                      |
| --------------------------------------------- | --------------------------- |
| Success code of the run-creating POST (202)   | proposal                    |
| `maxSteps`, timeout, token budget, retry caps | proposal                    |
| Outcome codes for limits and policy rejection | proposal                    |
| Approval expiry and its outcome               | open                        |
| Compaction strategy                           | open (F1 ADR)               |
| Parallel execution of tool calls              | proposal (sequential first) |
| Event retention window                        | proposal                    |
