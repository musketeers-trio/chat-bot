# Chatbot platform

A multi-tenant, API-first chatbot platform in TypeScript. Custom-software companies (tenants) connect their app logic as **skills**, use **their own LLM keys** (BYOK), and call one API. Messaging channels (WhatsApp, Telegram) come after GA.

**Status:** Phase 0 (foundations) scaffolded. No product code yet. See [docs/README.md](docs/README.md) for what is left to close Phase 0.

## Quick start

Requires Node 22 LTS (`.nvmrc`), pnpm 12 (pinned in `package.json`) and Docker.

```bash
corepack enable          # makes the pinned pnpm available
pnpm install
cp .env.example .env     # then fill in API_KEY, and GEMINI_API_KEY or LLM_PROVIDER=fake
pnpm dev                 # infra + migrations + API + worker, in one tabbed console
```

### `pnpm dev`

One command for local development (`scripts/dev.ts`). In order it:

1. loads `.env` (it stops and says so if the file is missing);
2. checks that Docker is running, and on Windows starts Docker Desktop if it is not;
3. runs `docker compose up -d --wait` (Postgres, Redis, OTel collector, Jaeger);
4. applies the database migrations;
5. starts the API and the worker (only the API when `RUN_MODE=standalone`) and follows the infra logs.

The output opens in a full-screen console with one tab per process, plus an `all` tab that shows every line with a colored prefix. A dot next to each tab is green while the process runs and red if it crashed.

| Key                        | Action                                 |
| -------------------------- | -------------------------------------- |
| `1`-`9`, `←` / `→`, `Tab`  | Switch tab                             |
| `↑` / `↓`, `PgUp` / `PgDn` | Scroll                                 |
| `End`                      | Follow the output again                |
| `r`                        | Restart the process of the current tab |
| `c`                        | Clear the current tab                  |
| `q`, `Ctrl+C`              | Stop the API and the worker, and exit  |

The API listens on `http://127.0.0.1:3000` (`PORT`) and the trace UI on `http://localhost:16686`. Quitting leaves Postgres and Redis running; `pnpm infra:down` stops them. `pnpm dev --plain`, or any non-interactive terminal, prints prefixed lines instead of tabs.

To run the pieces by hand instead: `pnpm infra:up`, `pnpm db:migrate`, `pnpm api`, `pnpm worker`. These do not load `.env` themselves, so the variables must already be in the environment.

## Commands

| Command                            | What it does                                      |
| ---------------------------------- | ------------------------------------------------- |
| `pnpm dev`                         | Run everything locally in a tabbed console        |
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
