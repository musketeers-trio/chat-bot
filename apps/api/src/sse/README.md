# apps/api/src/sse

> **Built in:** F1 (internal), F5 (public)

Streaming endpoints.

## What to build

- `GET /api/v1/runs/{id}/events`: replay from `Last-Event-ID`, then follow. 204 when no stream is active.
- Every event has an `id`. Final event `done`.

## Rules

- Disconnecting never cancels the run.

Package guide: [../../README.md](../../README.md)
