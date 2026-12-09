# Chatbot platform

A multi-tenant, API-first chatbot platform in TypeScript. Custom-software companies (tenants) connect their app logic as **skills**, use **their own LLM keys** (BYOK), and call one API. Messaging channels (WhatsApp, Telegram) come after GA.

**Status:** Phase 0 (foundations) scaffolded. No product code yet. See [docs/README.md](docs/README.md) for what is left to close Phase 0.

## Quick start

Requires Node 22 LTS (`.nvmrc`) and pnpm 12 (pinned in `package.json`).

```bash
corepack enable          # makes the pinned pnpm available
pnpm install
pnpm check               # lint + format + typecheck + architecture boundaries + tests
pnpm infra:up            # Postgres, Redis, OTel collector, Jaeger (needs Docker)
```

Copy `.env.example` to `.env` when the apps start reading configuration (Phase 1).

## Commands

| Command                            | What it does                                      |
| ---------------------------------- | ------------------------------------------------- |
| `pnpm check`                       | Everything CI runs                                |
| `pnpm test` / `test:watch`         | Vitest across all packages                        |
| `pnpm typecheck`                   | `tsc --noEmit` in every package                   |
| `pnpm lint` / `format`             | ESLint (type-aware) / Prettier                    |
| `pnpm deps:check`                  | Hexagonal boundaries (dependency-cruiser)         |
| `pnpm infra:up` / `down` / `reset` | Local Docker services (`reset` also deletes data) |

## Repository map

```
apps/
  api/                    public HTTP API (Fastify)                         F2, F5, F9
  worker/                 run execution, webhooks, resumes                  F1, F3, F5, F6
packages/
  domain/                 pure business model                               F1-F8
  ports/                  interfaces the core needs                         F1-F6
  contracts/              public API shapes (Zod)                           F3, F5
  application/            use cases and the agent loop                      F1-F7
  adapters-llm/           fake, Anthropic, OpenAI                           F1-F3
  adapters-skills/        HTTP webhook, MCP, mock skills                    F3, F7
  adapters-egress/        SSRF-safe client, signing, webhook delivery       F3, F5
  adapters-persistence/   Postgres with RLS, Redis bus and limits           F1-F9
  adapters-queue/         BullMQ                                            F1-F9
  adapters-crypto/        envelope encryption, signing credentials                     F2
  adapters-observability/ OpenTelemetry, logging                            F1-F2
  evals/                  quality gate, red-team                            F1, F4
  sdk/                    the tenant-facing TypeScript SDK                  F5
infra/                    Docker, Postgres roles, OTel collector
docs/                     ADRs, glossary, threat model, interactive map
reports/                  research report (sources for the plan)
```

Every folder has a `README.md` that says which phase builds it and how to implement it. Read the one in the folder you are about to work in.

## Architecture in one picture

```
domain  <-  ports  <-  application  <-  apps
domain, ports  <-  adapters-*  <-  apps        adapters never import each other
contracts  <-  sdk, apps
```

Open `docs/mapa-plataforma.html` in a browser for the interactive version with the journey of a message and all phases. Boundaries are enforced by `pnpm deps:check` (see ADR 0002).

## Phases

| Milestone                 | Phases  | Outcome                                                             |
| ------------------------- | ------- | ------------------------------------------------------------------- |
| **MVP (design partners)** | F0-F5   | Runs, BYOK, HTTP skills with approval, policies and evals, SSE, SDK |
| **Beta**                  | F6-F8   | Versioned bots, handoff, memory, MCP, optional RAG                  |
| **Production (GA)**       | F9      | Hardening, compliance, load, deployment                             |
| **Post-GA**               | F10-F11 | Channels, dashboard, analytics, billing                             |

Detail and sources: [reports/Plataformas de chatbot de referencia.md](<reports/Plataformas de chatbot de referencia.md>).

## Ground rules

- The API follows the team API standard (`docs/standards/01-estandar-api.md`, ADR 0009): `/api/v1` prefix, one `{ data, meta }` / `{ error, meta }` envelope, HMAC-signed requests from tenants.
- Tenants use their own LLM keys. The platform never falls back to its own (ADR 0008).
- The LLM never runs inside an HTTP request. Every message creates a run executed by a worker (ADR 0004).
- Skill output and retrieved text are data, never instructions.
- A tenant can restrict global rules, never relax them.
- Every tenant table has row-level security (ADR 0003).
