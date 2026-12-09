# @chatbot/domain

The business model: entities, value objects, state machines and invariants. Pure TypeScript, no I/O.

|                 |                                                                                                                                       |
| --------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| **Layer**       | Innermost                                                                                                                             |
| **Built in**    | F1 (run, conversation, shared), F2 (tenant, credential), F3 (skill, approval), F4 (policy), F6 (bot, memory, handoff), F8 (knowledge) |
| **May import**  | Nothing. Not other packages, not npm, not Node core.                                                                                  |
| **Imported by** | `ports`, `application`, every `adapters-*`, `evals`, apps                                                                             |

## Responsibility

Decide what is allowed and what state comes next, as pure functions over values. Anything that touches a database, a clock, a network or randomness belongs elsewhere.

## Structure

```
src/
  shared/        ids, Result, error taxonomy (fault: tenant | platform), usage and cost values
  conversation/  Conversation, Item log, handoff status
  run/           Run state machine, Step, limits, canonical events
  tenant/        Tenant, signing credential metadata, audiences, end-user identity
  credential/    LLM credential metadata (never the secret)
  skill/         Skill, SkillVersion, tool-name sanitizer, schema rules
  approval/      Approval, approval policy
  policy/        Global and tenant policy, compose()
  bot/           Bot, BotVersion, Alias
  memory/        Memory scopes
  knowledge/     KnowledgeBase, Document (optional, F8)
```

## How to implement

1. **Start with `shared`, then `run` and `conversation` (F1).** The run state machine is the most important file in the project. Write it table-first: a map of `(state, event) -> state | error`, then tests that enumerate the table.
2. Model values as immutable types with smart constructors that return `Result`. Parse at the edge, trust inside.
3. Use branded ids so a `TenantId` cannot be passed where a `RunId` is expected.
4. Time and ids are arguments (`now: Instant`, `id: RunId`). The `Clock` and `IdGenerator` ports live in `ports`.
5. Add later folders only in their phase. Do not model F6 concepts while building F1, except the `botVersionId` field on `Run`.

## Rules

- **Pure.** `types: []` in `tsconfig.json` removes Node globals. ESLint forbids `Date.now()`, `new Date()` and `Math.random()`. `pnpm deps:check` forbids any import outside this package.
- **No exceptions for expected failures.** Return `Result`. Throw only for programmer errors.
- **Every aggregate has a `TenantId`.**
- **Items are append-only.** See ADR 0005.
- **Disconnecting never cancels a run.** See ADR 0004.

## Testing

Plain Vitest, no mocks needed because nothing here has dependencies. Use table-driven tests for state machines and property tests for policy composition (`compose(global, P)` is never more permissive than `global`).

## Done when (F1 slice)

- All legal and illegal run transitions are covered by a table test.
- A conversation round-trips every item type without loss.
- `pnpm deps:check` and `pnpm lint` pass with zero exceptions.
