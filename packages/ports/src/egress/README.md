# packages/ports/src/egress

> **Built in:** F3

Outbound HTTP to tenant-controlled URLs.

## What to build

- `EgressHttpClient`: the SSRF-safe client every outbound call must use (skills, MCP discovery, outbound webhooks, custom LLM base URLs).
- `WebhookSigner`: signs a payload per Standard Webhooks and returns the three headers.

## Rules

- Anything that calls a tenant URL takes this port. No adapter may open its own `fetch` to a tenant host.

Package guide: [../../README.md](../../README.md)
