# @chatbot/application

Use cases and the agent loop. Orchestrates domain objects through ports.

|                 |                                                                                                                                                             |
| --------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Layer**       | Application                                                                                                                                                 |
| **Built in**    | F1 (run engine, HandleMessage), F2 (tenants, credentials, cost), F3 (skills, approvals), F4 (guardrails, hooks), F6 (versions, handoff), F7 (MCP use cases) |
| **May import**  | `@chatbot/domain`, `@chatbot/ports`. Nothing else, not even npm packages.                                                                                   |
| **Imported by** | `apps/*`, `evals`                                                                                                                                           |

## Responsibility

Turn a request into a sequence of domain decisions and port calls. Holds no framework, no SQL, no HTTP.

## Structure

```
src/
  run-engine/   executeRun: the durable agent loop
  use-cases/    one file per use case (HandleMessage, ApproveToolCall, PublishBotVersion...)
  guardrails/   input, output and per-tool checks   (F4)
  hooks/        lifecycle hooks around a turn        (F4)
  services/     context window, cost accounting, capability checks, approval tokens
```

## How to implement

1. **Run engine first (F1).** `executeRun(runId)` loads the run, builds the context, calls `LlmProvider`, executes tool calls through `SkillExecutor`, persists each step, and loops until a stop condition: final answer, `maxSteps` (default 10), token budget, total timeout (default 120 s), cancel, or approval needed.
2. **Persist, then act.** Write the step intent first. Use `runId + stepIndex + callId` as the idempotency key. A worker killed mid-run and restarted must not repeat any effect.
3. **Tool errors are data.** A failing skill becomes a `tool.error` for the model, with a retry cap per tool and per run. It does not crash the run.
4. **Use cases are thin.** One command in, `Result` out. Authorization happens here, using the tenant context passed by the caller.
5. **Constructor injection.** Every dependency is a port passed in. No module-level singletons.
6. Add each F2-F7 use case in its own phase, with its tests, before touching the API.

## Rules

- Imports are limited to `domain` and `ports` (enforced by `pnpm deps:check`).
- No `Date.now()`, `new Date()` or `Math.random()` (ESLint). Use `Clock` and `IdGenerator`.
- Skill output and retrieved text are **data**, placed in `tool_result`, never in the system prompt (F4).

## Testing

All tests run with fakes from `@chatbot/ports/testing` and `FakeLlmProvider`. Required scenarios: plain answer, one tool, chained tools, tool failure, step limit, requires approval, worker killed after step 2 and resumed.

## Done when (F1 slice)

- A run with 3 simulated tool calls completes and emits the full canonical event list.
- Killing the worker mid-run and restarting it duplicates no effect.
- Events replay in order by id.
