# Chatbot platform app-logic

Rules and logic specific to this application: a multi-tenant, API-first chatbot platform where tenants register skills and bring their own LLM keys. They win over the general files one level up (`../`). `conventions.md` is always loaded; read the rest when the task touches the area.

| Task touches                                                                                           | Read                              |
| ------------------------------------------------------------------------------------------------------ | --------------------------------- |
| Any code                                                                                               | `conventions.md`                  |
| What the app is, who uses it, the end-to-end journey of one message                                    | `overview.md`                     |
| Tenants, signing credentials, request authentication, audiences, end-user tokens, scopes, test vs live | `tenancy-and-auth.md`             |
| LLM keys, encryption, providers, model capabilities, tokens and cost                                   | `byok-and-llm.md`                 |
| Messages, conversations, runs, the agent loop, state machine, events, SSE, cancel, context window      | `run-lifecycle.md`                |
| Skills, tool calls, HTTP execution, egress and signing, approvals, async skills, MCP                   | `skills-and-approvals.md`         |
| Policies, guardrails, prompt injection, PII, hooks, evals as a quality gate                            | `policy-and-guardrails.md`        |
| Bots, versions, aliases, traffic split, memory scopes, handoff                                         | `bots-memory-handoff.md`          |
| Knowledge base and retrieval (optional, F8)                                                            | `knowledge-base.md`               |
| Any API route, envelope, error code, pagination, idempotency, rate limit, webhook, versioning          | `api-contract.md`                 |
| Tables, row-level security, audit log, retention, erasure                                              | `data-model.md`                   |
| Secrets, signing, SSRF, logs, abuse, threat model                                                      | `app-security.md`                 |
| Tracing, metrics, cost reporting, configuration, infrastructure, CLI commands, deployment              | `observability-and-operations.md` |
| Writing tests, evals, acceptance checks                                                                | `testing.md`                      |
| Planning, phase scope, "done when", open decisions                                                     | `phases-and-decisions.md`         |

Keep this table current: every new file needs one row saying when to read it.

## How these files relate to the rest of the repository

| Where                                      | What it holds                                                                   |
| ------------------------------------------ | ------------------------------------------------------------------------------- |
| `ai/app-logic/` (here)                     | **How the app behaves**, step by step. The behavior specification.              |
| `docs/adr/`                                | **Why** each architectural decision was made, and what is still open.           |
| `docs/standards/01-estandar-api.md`        | The team API standard. Normative for every API surface.                         |
| `docs/glossary.md`, `docs/threat-model.md` | Vocabulary, and risks mapped to phases.                                         |
| Folder `README.md` files                   | **How to implement** each module, in its phase.                                 |
| `reports/`, `research_notes/`              | Research with sources. Some of its early choices are superseded (see ADR 0009). |
| `docs/mapa-plataforma.html`                | Interactive map of the architecture and phases (Spanish).                       |

If two places disagree, the accepted ADR and the API standard decide, and the other text is corrected.

## Suggested reading order for someone new

1. `overview.md` (the whole picture and the journey of a message)
2. `run-lifecycle.md` (the core)
3. `skills-and-approvals.md`
4. `tenancy-and-auth.md` and `byok-and-llm.md`
5. `api-contract.md`
6. The rest as the task requires
