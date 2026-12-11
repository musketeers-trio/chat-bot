# packages/ports/src/client-events

The persisted activity log: what happens to each person talking to a company's assistant, and to each company.

## What it is

- `ClientEventLog.append(event)` and `list(query)`. Append-only.
- An event holds facts and references (an `itemId`), never the text a person wrote.

## Rules

- Append is idempotent by `(tenantId, key)`, because a run job may execute twice.
- `list` with no `tenantId` reads every company. The port does not decide who may; the use case does (platform team only).
- A failed append must never fail the message or the run it describes. Callers swallow and log it.

Package guide: [../../README.md](../../README.md)
