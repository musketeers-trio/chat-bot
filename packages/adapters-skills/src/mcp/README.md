# packages/adapters-skills/src/mcp

> **Built in:** F7

Executes tools exposed by a tenant's MCP server.

## What to build

- Target spec MCP 2026-07-28 (stateless, `Mcp-Method` and `Mcp-Name` headers). Keep 2025-11-25 compatible for the 12-month window.
- OAuth 2.1: PKCE S256, `resource` parameter, `iss` validation, client metadata document, no token passthrough.
- Pin the `tools/list` hash. A changed list disables new or modified tools until the tenant re-approves.
- Map `input_required` (multi round-trip) to `requires_action`.

## Rules

- Streamable HTTP only.
- Before starting this phase, verify which `@modelcontextprotocol/sdk` version implements 2026-07-28 (currently unconfirmed).

Package guide: [../../README.md](../../README.md)
