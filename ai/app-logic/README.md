# Chatbot platform app-logic

Rules and context specific to this platform: a multi-tenant, API-first chatbot service in TypeScript where tenants connect skills and bring their own LLM keys. They win over the general files one level up (`../`). `conventions.md` is always loaded; read the rest when the task touches the area.

These files are an index, not a second copy. The source of truth is the ADRs, the glossary, the map and the README in each package folder. When a file here and a source disagree, the source wins; report the mismatch.

| Task touches                                                                   | Read                                                                                                                               |
| ------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------- |
| Any code                                                                       | `conventions.md`                                                                                                                   |
| Choosing what to build next, or checking a task fits the plan                  | `docs/mapa-plataforma.html` (phases F0-F11: deliverables, key decisions, done when) and `docs/README.md` (phase status)            |
| How a message travels end to end; runs, steps, events, approvals               | `message-flow.md`, then `docs/adr/0004-runs-decoupled-from-http.md`                                                                |
| A domain word, or naming anything new                                          | `docs/glossary.md` (add the word there first)                                                                                      |
| Any code inside a package or app                                               | That folder's `README.md`: phase, what to build, rules, done when                                                                  |
| Imports between packages, a new package                                        | `docs/adr/0002-monorepo-and-hexagonal-boundaries.md`, `packages/README.md`, `.dependency-cruiser.cjs`                              |
| Database tables, queries, migrations, tenant isolation                         | `docs/adr/0003-tenancy-with-row-level-security.md`                                                                                 |
| Conversation items, LLM adapters, provider mapping                             | `docs/adr/0005-provider-independent-item-log.md`                                                                                   |
| HTTP routes, request and response shapes, error codes, pagination, idempotency | `docs/adr/0009-adopt-api-standard.md`, `docs/standards/01-estandar-api.md`, `packages/contracts/src/errors/README.md`              |
| Tenant authentication, signing credentials, end-user tokens, skill identity    | `docs/adr/0010-end-user-identity-platform-tokens.md`, `docs/adr/0009-adopt-api-standard.md`                                        |
| Tenant LLM keys, encryption, BYOK                                              | `docs/adr/0008-no-platform-key-fallback.md`                                                                                        |
| MCP servers as skill sources                                                   | `docs/adr/0006-mcp-target-version.md`                                                                                              |
| Outbound webhooks, rate-limit headers                                          | `docs/adr/0007-api-versioning-and-errors.md` (only the parts 0009 did not supersede)                                               |
| Security risk of a feature, guardrails, prompt injection                       | `docs/threat-model.md` and `../security.md`                                                                                        |
| A decision nobody has made yet                                                 | `docs/adr/README.md` (open column) and `reports/Plataformas de chatbot de referencia.md`, section 4. Ask; do not decide by default |

`reports/` and `research_notes/` are research. Where they contradict an ADR (for example `/v1`, `Api-Version`, RFC 9457 errors, tenant JWTs), the ADR wins.

Keep this table current: every new file needs one row saying when to read it.
