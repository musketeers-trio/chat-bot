# 0006. MCP target version

- **Status:** Proposed
- **Date:** 2026-12-09

## Context

MCP is a skill source from Phase 7. The spec 2026-07-28 breaks with earlier versions: no `initialize` handshake and no `Mcp-Session-Id` (stateless), required `Mcp-Method` and `Mcp-Name` headers, multi round-trip requests (`input_required`) replacing server-initiated elicitation and sampling, and OAuth 2.1 requirements (PKCE S256, `resource`, `iss` validation).

## Decision

- Target **2026-07-28**. Keep compatibility with 2025-11-25 during the announced minimum 12-month deprecation window.
- **Streamable HTTP only.** The old HTTP+SSE transport is deprecated.
- Stateless fits horizontally scaled workers.
- All MCP network access, including OAuth discovery URLs, goes through the SSRF-safe egress client.
- Tool annotations such as `readOnlyHint` are untrusted and never decide approval.

## Consequences

- **Gate before Phase 7:** confirm which `@modelcontextprotocol/sdk` version implements 2026-07-28. The research could not confirm it (npm showed 1.32.2 on 2026-12-09).
- If the SDK lags, Phase 7 either targets 2025-11-25 first or wraps the stateless protocol directly.
