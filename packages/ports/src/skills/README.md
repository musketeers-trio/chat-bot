# packages/ports/src/skills

> **Built in:** F3 (HTTP), F7 (MCP)

Executing a tenant skill.

## What to build

- `SkillExecutor.execute(call, context)` returning `{ data, stateUpdates?, messages? }` or a typed failure.
- Typed failures with names the model can use: `skill.error.timeout`, `skill.error.http`, `skill.error.schema`.
- `SkillContext`: run, tenant, end-user identity (forwarded in the platform-signed call), environment (test or live).

## Rules

- The result is data for the model, never instructions.
- The port knows nothing about HTTP or MCP.

Package guide: [../../README.md](../../README.md)
