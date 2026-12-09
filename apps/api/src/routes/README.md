# apps/api/src/routes

> **Built in:** F5

HTTP routes, grouped by resource under `/api/v1`, one route group per audience (tenant system, tenant staff, end user).

## What to build

- Conversations, messages, runs (events, cancel), approvals, skills, credentials, bots, versions, aliases.
- Each handler: validate with a contract schema, call one use case, map the result.

## Rules

- Routes never call a repository directly.
- `POST` that creates a message or run requires an `Idempotency-Key`.

Package guide: [../../README.md](../../README.md)
