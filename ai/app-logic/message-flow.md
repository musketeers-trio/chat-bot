# How a message travels

The 13 steps of one chat turn, from the map's "journey of a message" (`docs/mapa-plataforma.html`), with the code that owns each step and the phase that builds it. Read it to know where a change belongs and what it must not break.

| #   | Step                        | What happens                                                                                                                                                        | Owner                                                           | Phase                |
| --- | --------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------- | -------------------- |
| 1   | End user writes             | The end user types in the tenant's own app: web, mobile or internal system.                                                                                         | Tenant app                                                      | -                    |
| 2   | Tenant app calls the API    | `POST /api/v1/conversations/{id}/messages`, HMAC-signed (the secret never travels), with the end-user token and an `Idempotency-Key`.                               | `apps/api/src/routes`, `apps/api/src/plugins`                   | F2, F5               |
| 3   | Run created and queued      | The API validates, creates the run as `queued`, enqueues it and returns its id at once.                                                                             | `application/src/use-cases` (`HandleMessage`), `adapters-queue` | F1                   |
| 4   | Tenant app opens the stream | `GET /api/v1/runs/{id}/events` over SSE. On reconnect, `Last-Event-ID` replays missed events.                                                                       | `apps/api/src/sse`, `adapters-persistence/src/redis/event-bus`  | F1, F5               |
| 5   | Worker picks up the run     | Loads the pinned bot version: prompt, model, pinned skill versions, policy. Open conversations stay on their version.                                               | `apps/worker/src/processors`, `application/src/run-engine`      | F1, F6               |
| 6   | Input guardrails            | Global rules first, then tenant rules, which can only restrict. Checks for prompt injection.                                                                        | `application/src/guardrails`                                    | F4                   |
| 7   | Tenant key decrypted        | Only in the worker, only for this call. Never in logs, prompts or responses.                                                                                        | `adapters-crypto`                                               | F2                   |
| 8   | Call the tenant's LLM       | Tokens stream out as `message.delta` events, published to Redis and delivered by SSE.                                                                               | `adapters-llm` behind `ports/src/llm`                           | F1 (fake), F2 (real) |
| 9   | The model asks for a skill  | The tool's guardrail runs. If the skill needs approval (a payment, say), the run pauses in `requires_action` and the app gets the event.                            | `application/src/run-engine`, `domain/src/approval`             | F3                   |
| 10  | Skill executes              | With a valid single-use approval, the executor calls the tenant endpoint: validated IP, Standard Webhooks signature, 5 s timeout, one retry on a transient failure. | `adapters-skills`, `adapters-egress`                            | F3                   |
| 11  | Result comes back as data   | The skill response enters as a `tool_result` item, never as an instruction. The model writes the answer, which passes the output guardrail.                         | `application/src/run-engine`, `application/src/guardrails`      | F3, F4               |
| 12  | Saved and measured          | Items, usage and cost of the turn are stored; the OpenTelemetry trace closes.                                                                                       | `adapters-persistence`, `adapters-observability`                | F1, F2               |
| 13  | Run ends                    | The stream delivers `run.completed` and `done`. A signed webhook also goes to the tenant in case it was not listening.                                              | `adapters-egress/src/webhook-delivery`                          | F1, F5               |

## Run states

`queued -> in_progress -> requires_action <-> in_progress -> completed | failed | cancelled`

Transitions are pure functions in `domain/src/run` that return a `Result`. Cancel is an explicit transition (`POST /api/v1/runs/{id}/cancel`); a disconnected client does not cancel anything.

## Invariants every change keeps

- The LLM never runs inside the HTTP request (step 3).
- Each step is persisted before its side effect, keyed by `runId + stepIndex + callId`. A worker killed mid-run resumes without repeating an effect (steps 5-11).
- Event ids are sequential per run, so a stream replays in order (steps 4, 8, 13).
- Skill output and retrieved content are data inside `tool_result`. They never reach the system prompt and cannot widen the tool set (step 11).
- An approval is used once and is bound to the tool name, `callId` and input hash. The policy is checked again on resume (steps 9-10).
- The end-user identity reaches skills only inside the platform-signed request body, as `end_user: { id, attributes }` (step 10, ADR 0010).
- Tenant keys exist in clear only in the worker, for one call (step 7, ADR 0008).

If a change alters one of these steps, update this file and the map in the same change.
