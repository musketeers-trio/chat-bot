# packages/sdk/src/streaming

> **Built in:** F5

SSE consumption.

## What to build

- Reader that resumes with `Last-Event-ID`.
- Helper to cancel a run (`POST /api/v1/runs/{id}/cancel`): closing the connection does not stop generation.

## Rules

- Works in browsers and Node.

Package guide: [../../README.md](../../README.md)
