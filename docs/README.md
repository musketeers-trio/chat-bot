# docs

Project documentation. Start here.

| Document                                                                                                   | What it is                                                                                                                                                          |
| ---------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [api.md](api.md)                                                                                           | **The company API.** How a company connects its server and everything it can do: conversations, runs, event stream, acting as the person, confirmations and skills. |
| [company-onboarding.md](company-onboarding.md)                                                             | How a company gets started: sign-up, approval, API key, AI provider, rules, console chat.                                                                           |
| [frontend-integration.md](frontend-integration.md)                                                         | HTTP reference for front ends and the console: envelope, routes, event stream, accounts.                                                                            |
| [mapa-plataforma.html](mapa-plataforma.html)                                                               | Interactive map: architecture, the 13-step journey of a message, phases, open decisions. Open it in a browser.                                                      |
| [../reports/Plataformas de chatbot de referencia.md](<../reports/Plataformas de chatbot de referencia.md>) | Research report. 35 gaps found against reference platforms, the full F0-F11 plan, sources.                                                                          |
| [adr/](adr/README.md)                                                                                      | Architecture decisions and what is still open.                                                                                                                      |
| [glossary.md](glossary.md)                                                                                 | One meaning per domain word.                                                                                                                                        |
| [threat-model.md](threat-model.md)                                                                         | OWASP risks and platform-specific threats mapped to phases.                                                                                                         |

Team standards: [standards/](standards/README.md). The API standard is adopted in [ADR 0009](adr/0009-adopt-api-standard.md).

## Phases at a glance

| Milestone                 | Phases  | Outcome                                                                              |
| ------------------------- | ------- | ------------------------------------------------------------------------------------ |
| **MVP (design partners)** | F0-F5   | Private API v1: runs, BYOK, HTTP skills with approval, policies and evals, SSE, SDK. |
| **Beta**                  | F6-F8   | Versioned bots, handoff, memory, MCP, optional RAG.                                  |
| **Production (GA)**       | F9      | Hardening, compliance, load, deployment.                                             |
| **Post-GA**               | F10-F11 | Channels (widget, Telegram, WhatsApp), dashboard, analytics, billing.                |

Every package and folder has its own `README.md` saying which phase builds it and how to implement it.

## Phase 0 status

Phase 0 closes when all of these hold:

- [x] Monorepo, strict TypeScript, lint, formatting, tests, architecture-boundary check.
- [x] CI workflow written (not yet run: the project is not a git repository yet).
- [x] Docker Compose with Postgres (two roles, pgvector), Redis (`noeviction`), OTel collector, Jaeger (written; not run, Docker is not installed on this machine).
- [x] Glossary, threat model, ADRs 0001-0009 written.
- [ ] ADRs 0002, 0003, 0005, 0006 and 0008 moved from `Proposed` to `Accepted` (0004, 0009 and 0010 already are; 0007 is partly superseded by 0009). They need your explicit approval.
- [ ] First PR passes CI.
- [ ] `docker compose up` verified on a machine with Docker.

## Open decisions that block Phase 1

Decision 12 (API versioning, ADR 0009) and decision 4 (end-user identity, ADR 0010) are closed. Decision 11 is closed too (own state machine, ADR 0004). No open decision blocks Phase 1 now. The full list of 13 is in the research report, section 4.
