# packages/ports/src/events

> **Built in:** F1

The per-run event bus behind SSE and webhooks.

## What to build

- `EventBus.publish(runId, event)` assigning sequential ids; `subscribe(runId, { fromId })` replaying then following.
- Retention window for replay.

## Rules

- Ordering is guaranteed per run, not globally.

Package guide: [../../README.md](../../README.md)
