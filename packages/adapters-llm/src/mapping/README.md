# packages/adapters-llm/src/mapping

> **Built in:** F2-F3

Canonical items and tool definitions to provider shapes.

## What to build

- Item-log to provider messages, per provider.
- Tool-definition schema normalizer: subset supported by each provider.
- Tool-name sanitizer application (MCP allows `.`, Anthropic's pattern does not).

## Rules

- Mapping is pure and table-tested with real provider fixtures.

Package guide: [../../README.md](../../README.md)
