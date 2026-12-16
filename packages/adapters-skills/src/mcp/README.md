# packages/adapters-skills/src/mcp

> **Built in:** F7 (first slice built: discovery, calls, re-approval, static token)

Lets a company's MCP server be a skill source. The platform is the MCP **client**.

## What is here

| File                       | Role                                                                                                                      |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| `mcp-http-client.ts`       | Minimal Streamable HTTP client (`tools/list`, `tools/call`) over the `EgressHttpClient` port. Implements `McpToolLister`. |
| `mcp-skill-invoker.ts`     | Runs an `mcp` skill: one `tools/call`, answered as a `SkillOutcome` (failures are named data, never thrown).              |
| `routing-skill-invoker.ts` | One `SkillInvoker` for every kind: `mcp` goes to the MCP invoker, `webhook` and `http` to `HttpSkillInvoker`.             |

The application side (connect, sync, update, delete a server) is `packages/application/src/console/mcp-servers.ts`; the routes are `/api/v1/mcp-servers` in `apps/api/src/console-routes.ts`.

## How it works

1. The company connects a server (`POST /api/v1/mcp-servers` with `slug`, `url`, optional `token`). The tools are read **before** anything is stored, so a wrong URL or token is reported at once.
2. Each tool becomes a skill of kind `mcp` named `serverSlug__tool` (sanitized; the real name is kept in `mcp.tool`). Its schema is rewritten into the strict subset (`toStrictSchema` in `domain`); a tool that cannot be is skipped and the reason is returned.
3. New tools start **disabled**, with `confirm: true` and `access: write`: annotations such as `readOnlyHint` are never trusted. The company approves a tool with `PATCH /api/v1/skills/:id { "enabled": true }` and may relax `confirm`.
4. `POST /api/v1/mcp-servers/:id/sync` reads the tools again: unchanged tools keep their approval, a changed description or schema **disables** the tool and bumps its version, a gone tool is removed, a new one is added disabled.
5. At run time the executor sends the call to the server's current URL with the server's token. The person's own credential is never forwarded to an MCP server (no token passthrough).

## Protocol

- Revision **2026-07-28** first: stateless, `MCP-Protocol-Version`, `Mcp-Method`, `Mcp-Name` (for `tools/call`), version and client info in `params._meta`. JSON or SSE answers are both read.
- A server that refuses it with a non-2026 error gets the **2025** flow: `initialize`, `notifications/initialized`, then the request with `Mcp-Session-Id`. The revision learned at discovery is stored on the server, so later calls skip the probe.
- `@modelcontextprotocol/sdk` is not used: its transports open their own connections, and every call to a tenant URL must go through the egress client (hard rule 7). On 2026-12-15 npm still listed `@modelcontextprotocol/sdk@1.32.2`; the 2026-07-28 revision ships in the separate v2 packages.
- The call's ids travel in `_meta` under `chatbot.platform/` (`call_id`, `idempotency_key`, `run_id`, `conversation_id`, `mode`). Arguments that are `null` (optional ones, in the strict schema) are left out.

## Not built yet

- **OAuth 2.1** connect flow (PKCE S256, `resource`, `iss` validation, refresh rotation). A static Bearer token is stored sealed per server instead.
- `input_required` (multi round-trip) pausing the run in `requires_action`: today the model is told the tool needs input that is not supported.
- `Mcp-Param-*` headers: tools whose schema uses `x-mcp-header` are skipped.
- The deprecated HTTP+SSE transport (intentionally never).

Package guide: [../../README.md](../../README.md)
