# @chatbot/adapters-skills

Implementations of `SkillExecutor`: HTTP webhook skills, MCP tools, and mocks.

|                 |                                                    |
| --------------- | -------------------------------------------------- |
| **Layer**       | Adapter                                            |
| **Built in**    | F3 (http-webhook, mock), F7 (mcp)                  |
| **May import**  | `@chatbot/domain`, `@chatbot/ports`, npm libraries |
| **Imported by** | `apps/*`                                           |

## Structure

```
src/
  http-webhook/  executes a tenant HTTP skill   (F3)
  mock/          mock skills for evals and sandbox (F3)
  mcp/           executes tools of a tenant MCP server (F7)
```

## How to implement

1. **Never open your own HTTP connection to a tenant host.** Take `EgressHttpClient` and `WebhookSigner` as constructor arguments. Their implementations live in `adapters-egress`; the app wires them together. (Adapters cannot import each other.)
2. **HTTP skill (F3).** Defaults, all configurable per skill:
   - timeout 5 s per attempt (up to 30 s);
   - one retry, only on timeout, dropped connection or 5xx; never on 4xx; only if the skill is marked idempotent;
   - response capped at 64 KiB, truncated with a notice to the model;
   - 3xx is a failure;
   - response validated against the skill's output schema;
   - circuit breaker per skill and per tenant.
3. **Failures are named data for the model:** `skill.error.timeout`, `skill.error.http`, `skill.error.schema`, `skill.error.forbidden` (403) and `skill.error.precondition` (404, 409, 422). They are returned, not thrown.
4. **Result shape:** `{ data, stateUpdates?, messages? }`. Read tolerantly: ignore unknown fields.
5. **Mock (F3).** Declarative: input matcher to canned output, plus latency and failure injection. Selected only in `test` mode or by evals. It must be unreachable with a live key.
6. **MCP (F7).** Target spec 2026-07-28 (stateless, `Mcp-Method` and `Mcp-Name` headers), compatible with 2025-11-25 during the deprecation window. OAuth 2.1 with PKCE S256, `resource`, `iss` validation, no token passthrough. Pin the `tools/list` hash and require re-approval when it changes. **Before starting F7, confirm which `@modelcontextprotocol/sdk` version implements 2026-07-28** (see ADR 0006).

## Rules

- Skill output is data, not instructions.
- MCP annotations (`readOnlyHint`...) are untrusted and never decide approval.
- Streamable HTTP only for MCP.

## Done when (F3)

- A skill that times out yields `skill.error.timeout` and the run continues.
- A skill answering 3xx, 4xx or an oversized body behaves as specified.
- The same executor passes the shared `SkillExecutor` contract suite.
