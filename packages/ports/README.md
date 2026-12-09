# @chatbot/ports

Interfaces that describe everything the core needs from the outside world. Types only.

|                 |                                                                                                                                                          |
| --------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Layer**       | Boundary between the core and adapters                                                                                                                   |
| **Built in**    | F1 (platform, queue, events, observability, persistence, llm interface, testing), F2 (llm real, crypto), F3 (skills, egress), F6 (persistence additions) |
| **May import**  | `@chatbot/domain` only. `src/testing` may also import `vitest`.                                                                                          |
| **Imported by** | `application`, every `adapters-*`, apps                                                                                                                  |

## Responsibility

Name the capabilities the core depends on (`LlmProvider`, `SkillExecutor`, `RunQueue`...) so that `application` can be written and tested before any real infrastructure exists. Every adapter implements one of these.

## Structure

```
src/
  llm/            LlmProvider, ModelCapabilities, typed LLM errors
  skills/         SkillExecutor, SkillContext, typed skill failures
  egress/         EgressHttpClient, WebhookSigner
  persistence/    Repositories, withTenant (unit of work), idempotency store
  queue/          RunQueue
  events/         EventBus
  crypto/         EnvelopeEncryptor, ApiKeyHasher, SecretGenerator
  observability/  Tracer, Meter, Logger
  platform/       Clock, IdGenerator
  testing/        Contract-test factories and fakes   (exported as @chatbot/ports/testing)
```

## How to implement

1. For each port, write the interface from the point of view of the **use case that needs it**, not the library that will implement it. If a method exists only because the first adapter needs it, it does not belong here.
2. Keep signatures in domain terms. No SDK, ORM, HTTP or OpenTelemetry types.
3. Write the **contract test** next to the port in `src/testing`: a function that takes an adapter factory and runs a Vitest suite. Every adapter, including the fakes, must pass it.
4. Put typed errors with the port that raises them, each with a stable `code` and a `fault` (tenant or platform, used to choose the API error code).

## Rules

- No implementations, no logic, no libraries. `pnpm deps:check` enforces it (only `testing/` is exempt, to import `vitest`).
- Credentials are method arguments, never constructor state (see ADR 0008).
- Every repository method takes a tenant context.

## Done when (F1 slice)

- `application` compiles and its tests run using only fakes from `@chatbot/ports/testing`.
- `FakeLlmProvider`, an in-memory queue and an in-memory event bus all pass their contract suites.
