# packages/ports/src/queue

> **Built in:** F1

Decoupling the HTTP request from run execution.

## What to build

- `RunQueue.enqueue(runId, { idempotencyKey })`, handler registration, cancel, retry policy.
- Webhook-delivery queue methods (F5).

## Rules

- Enqueue is idempotent by run id.
- A handler may be called twice for the same run. Handlers must be safe to repeat.

Package guide: [../../README.md](../../README.md)
