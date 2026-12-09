# packages/adapters-llm/src/capabilities

> **Built in:** F2

Per-model capability matrix.

## What to build

- Flags: forced tool, strict, parallel tool calls, deferred tools, Responses-API-only, context window.
- Lookup by provider and model id, with a conservative default for unknown models.

## Rules

- Reject unsupported combinations when a bot is configured, not at run time.

Package guide: [../../README.md](../../README.md)
