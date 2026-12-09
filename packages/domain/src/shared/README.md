# packages/domain/src/shared

> **Built in:** F1 (+F2 usage and cost)

Building blocks every aggregate uses.

## What to build

- Branded id types with validating constructors: `TenantId`, `ConversationId`, `RunId`, `ItemId`, `SkillId`, `BotId`, `BotVersionId`, `CredentialId`.
- `Result<T, E>` helpers. Expected failures are values, not exceptions.
- Error taxonomy. Every domain error has a stable `code` and a `fault`: `tenant` or `platform`. The API maps the code to the standard error envelope in F5 (ADR 0009).
- Usage and cost value objects (F2): input, cache-read, output and reasoning tokens, plus `pricing.version`.

## Rules

- No I/O and no globals: no `Date.now()`, `Math.random()`, `process`. Time and ids arrive as arguments (ESLint enforces it).
- Every aggregate carries a `TenantId`. There is no tenant-less entity except the platform-level global policy.

Package guide: [../../README.md](../../README.md)
