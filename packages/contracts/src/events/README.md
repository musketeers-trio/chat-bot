# packages/contracts/src/events

> **Built in:** F1 (internal shape), F5 (public)

Event payloads for SSE and outbound webhooks.

## What to build

- SSE events with `id`, `event`, `data`. Final event is `done`.
- Outbound webhook events: thin payloads under 20 KB (`run.completed`, `conversation.handoff_requested`, `skill.failed`, ...).

## Rules

- Events are immutable in the API version that generated them.

Package guide: [../../README.md](../../README.md)
