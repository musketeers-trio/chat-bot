# @chatbot/adapters-strands

**Spike, not wired into any app.** Finds out whether the Strands Agents SDK (TypeScript) can serve the platform's agents: one company context shared by all its users, and one child agent per end user with its own session and memory. The findings are in `odd/tasks/strands-runtime-spike.md`.

|                 |                                                                        |
| --------------- | ---------------------------------------------------------------------- |
| **Layer**       | Adapter                                                                |
| **Built in**    | Spike (no phase)                                                       |
| **May import**  | `@chatbot/domain`, `@chatbot/ports`, `@strands-agents/sdk`, `zod`      |
| **Imported by** | Nothing yet                                                            |
| **Boundary**    | Only this package may import `@strands-agents/sdk` (`pnpm deps:check`) |

## Structure

```
src/
  model/      a Strands `Model` that streams through our `LlmProvider` (the key stays in our adapters)
  skills/     company skills as Strands tools, run through our `SkillExecutor`, with an intent log
  runtime/    recovery of a run a dead worker left half done
  storage/    a Strands `Storage` over Postgres with row-level security (sessions and memory)
  testing/    scripted LLM, a tenant that honors idempotency keys, a PGlite pool
```

## Run the tests

```
node_modules/.bin/vitest run --project @chatbot/adapters-strands
```

The storage tests run real PostgreSQL (PGlite) and switch to a non-owner role, so row-level security is exercised without Docker.
