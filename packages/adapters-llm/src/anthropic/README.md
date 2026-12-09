# packages/adapters-llm/src/anthropic

> **Built in:** F2

Claude through the tenant's own key.

## What to build

- Map canonical items to `tool_use` / `tool_result` blocks. The result must come first and immediately after the call, or the API answers 400.
- Use the AI SDK (`ai`, pinned) or the official SDK as an implementation detail behind the port.
- Translate provider errors to the typed port errors.

## Rules

- Forced tool choice returns 400 on Claude Opus 5.5 and Sonnet 5.5. The capability matrix must say so.
- The key is passed per request and never stored in the adapter.

Package guide: [../../README.md](../../README.md)
