# packages/domain/src/run

> **Built in:** F1

A run is one execution of the agent loop for one incoming message. It is the central aggregate.

## What to build

- State machine: `queued -> in_progress -> requires_action <-> in_progress -> completed | failed | cancelled`. Transitions are pure functions returning `Result`.
- `Step` entity: one model call plus the tool calls it asked for.
- Limits value object: `maxSteps` (default 10), token budget, total timeout (default 120 s). Configurable per bot, capped by a global ceiling.
- Canonical event types: `run.created`, `run.step.started`, `run.step.completed`, `message.delta`, `tool_call.delta`, `tool_call.ready`, `tool.result`, `tool.error`, `run.requires_action`, `usage`, `error`, `run.completed`, `run.failed`, `run.cancelled`.
- Event ids are sequential per run so streams can resume.

## Rules

- Disconnecting a client never cancels a run. Cancel is an explicit transition.
- Illegal transitions return an error value. They never throw.
- The run stores `botVersionId` from F2 on, even before versioning exists.

## Done when

- Table-driven tests cover every legal and illegal transition.

Package guide: [../../README.md](../../README.md)
