# Phases and decisions

The build order, what each phase delivers, how to know it is done, and every decision still open. The behavior itself lives in the topic files; this file says **when** it is built and **when it counts as finished**. Status tags are defined in `conventions.md`.

## 1. Ordering principles

1. **Whatever changes the data model or the public contract goes before the MVP.** Runs, events, items, versions, idempotency and row-level security are cheap in F1 and very expensive after `/api/v1` is published.
2. **Whatever lets us measure goes first.** Tracing, cost per turn and evals come early, because under BYOK every token spent is the tenant's money.
3. Do not build a later phase's behavior early, except the data-model fields a phase explicitly prepares (for example `bot_version_id` on runs from F2).

## 2. Milestones

| Milestone                    | Phases  | Outcome                                                                              |
| ---------------------------- | ------- | ------------------------------------------------------------------------------------ |
| **MVP (design partners)**    | F0-F5   | Private API v1: runs, BYOK, HTTP skills with approval, policies and evals, SSE, SDK. |
| **Beta (controlled public)** | F6-F8   | Versioned bots, handoff, memory, MCP, optional knowledge base.                       |
| **Production (GA)**          | F9      | Hardening, compliance, load, deployment.                                             |
| **Post-GA**                  | F10-F11 | Channels, dashboard, analytics, billing.                                             |

## 3. Phases

### F0. Foundations and architecture decisions (scaffolded)

- **Builds:** pnpm workspace, strict TypeScript, lint, format, tests, boundary check, local Docker infra, CI workflow, glossary, ADRs, threat model, the guides in `ai/`.
- **Details:** `conventions.md`, `observability-and-operations.md`.
- **Done when:** an empty PR passes CI; `docker compose up` brings the stack up; ADRs approved; every threat-model risk assigned to a phase.
- **Status:** `pnpm check` passes locally (lint, format, typecheck, boundaries, 15 smoke tests). Not yet done: ADRs 0002, 0003, 0005, 0006 and 0008 still say Proposed; CI never ran; Docker stack never started.
- **Risks:** over-designing before code; ADRs left open and decided by default.

### F1. Run core with a fake LLM, events and measurement

- **Builds:** conversation, items, runs, steps; `HandleMessage`; the worker loop; `FakeLlmProvider`; canonical events; Redis event bus with sequential ids; spans; the eval harness in CI; typed response parts; context-window handling.
- **Details:** `run-lifecycle.md`, `observability-and-operations.md`, `testing.md`.
- **Done when:** a run with 3 simulated tool calls completes its states; killing the worker mid-run and restarting it duplicates no effect; events replay in order by id; every run produces a full trace; the harness runs in CI.
- **Risks:** shaping the item log around one provider (contrast it with the OpenAI and Anthropic shapes).

### F2. Tenants, isolation, BYOK, real providers

- **Builds:** tenants; signing credentials and HMAC authentication; end-user tokens; RLS everywhere; LLM credentials with envelope encryption; Anthropic and OpenAI adapters; capability matrix; versioned price table and cost per turn; basic retention; **audit log**; the declared route tree with `501` stubs and the central envelope.
- **Details:** `tenancy-and-auth.md`, `byok-and-llm.md`, `data-model.md`, `api-contract.md`.
- **Done when:** tenant A cannot read or infer tenant B's data, even through unique-key collisions; rotating a key does not cut runs; an invalid key gives a tenant-fault code; each turn stores usage and cost; no key pattern appears in any log; audited actions write append-only rows.
- **Risks:** a migration creating a table without RLS (the catalog test prevents it); KMS performance; stale price tables.

### F3. HTTP skills, safe output, approvals

- **Builds:** skill registry and versions; signed webhook executor; the SSRF-safe egress client; name sanitizer and per-provider schema normalizer; approvals with `requires_action`; identity forwarded to skills; mock skills.
- **Details:** `skills-and-approvals.md`.
- **Done when:** internal and metadata addresses and DNS rebinding are blocked; a signature older than 5 minutes is rejected; a skill needing approval pauses the run and only a valid single-use approval resumes it; a replay fails; a timeout becomes a `tool.error` and the run continues.
- **Risks:** accumulated retry latency; tenants asking for long timeouts (async pattern in F6); trusting a declared schema without validating output.

### F4. Policies, guardrails and evals as a gate

- **Builds:** two-layer policy engine; input, output and per-tool guardrails; hooks; injection handling; PII redaction; handoff signal; regression and capability suites; red-team in CI.
- **Details:** `policy-and-guardrails.md`.
- **Done when:** CI blocks a change that lowers `pass^3` or fails a red-team plugin; a hidden instruction in skill output does not trigger another skill; a tenant policy that relaxes a global rule is rejected on save.
- **Risks:** who pays eval costs; guardrail false positives; Promptfoo is owned by OpenAI.

### F5. Public API v1 and developer experience (closes the MVP)

- **Builds:** the full `/api/v1` contract; OpenAPI from Zod; resumable SSE and cancel; outbound webhooks; SDK; test and live modes; documentation and quickstart; idempotency; basic rate limits.
- **Details:** `api-contract.md`.
- **Done when:** a design partner integrates a bot with 2 skills using only the docs and the SDK; repeating a POST with the same `Idempotency-Key` makes no second LLM call; dropping and resuming SSE loses nothing; the OpenAPI document matches the runtime.
- **Risks:** freezing a flawed contract (mitigated by the `preview` label during Beta).

### F6. Bot lifecycle, memory and handoff

- **Builds:** draft, immutable versions, aliases with traffic split and rollback; memory scopes; handoff with API and events; async skills; session idle timeout.
- **Details:** `bots-memory-handoff.md`, `skills-and-approvals.md` section 11.
- **Done when:** publishing v2 does not change open v1 conversations; rollback takes under a minute; a conversation in `human` never reaches the model.
- **Risks:** a snapshot that forgets a component (such as the knowledge index); cross-session memory versus data protection.

### F7. MCP as a skill source

- **Builds:** server-side MCP client, OAuth 2.1 connect flow, token vault, tool-list pinning and re-approval, structured output mapping.
- **Details:** `skills-and-approvals.md` section 13, ADR 0006.
- **Gate before starting:** confirm which `@modelcontextprotocol/sdk` version implements spec 2026-07-28.
- **Done when:** a reference MCP server with OAuth connects, lists tools and runs them with approval; a changed tool list exposes nothing until re-approved; a `resource_metadata` pointing to an internal IP is blocked.
- **Risks:** SDK maturity against the 2026-07-28 spec; OAuth friction for tenants.

### F8. Knowledge base (optional, decision 1)

- **Builds:** ingestion with provenance, chunking, embeddings with the tenant's key, pgvector hybrid search, citations, deletion and reindexing.
- **Details:** `knowledge-base.md`.
- **Done when:** answers cite sources; no cross-tenant leak; deleting a document removes it from the index; a fidelity eval suite exists.
- **Risks:** chunking, reranking and fidelity metrics were not researched; BYOK for embeddings unconfirmed.

### F9. Production hardening (GA)

- **Builds:** limits and quotas, retention and erasure, audit read access, DPA and sub-processors, load and chaos tests, pentest, runbooks, backups and DR, deployment with rollback.
- **Details:** `observability-and-operations.md`, `data-model.md`, `app-security.md`.
- **Done when:** the load test meets the SLO with a noisy tenant active; the pentest leaves no open critical finding; erasing an end user removes messages, memory, traces and retrieved data; a DR drill meets its objectives.
- **Risks:** the RateLimit headers may change before becoming an RFC; retention scattered across stores.

### F10. Channels (post-GA)

- **Builds:** `ChannelAdapter`; embeddable widget with resumable streaming and end-user tokens; Telegram, then WhatsApp; handoff with an external desk.
- **Done when:** the same bot version answers on all three channels with correct rendering, and handoff works end to end with a desk.
- **Risks:** WhatsApp template policies and the 24-hour window (not researched). Do not model on the Bot Framework SDK (archived).

### F11. Dashboard, analytics, billing (post-GA)

- **Builds:** console for bots, versions, skills, keys and policies; transcript viewer; analytics; eval editor; platform billing separate from LLM spend; staff roles.
- **Done when:** a tenant can sign up, configure, publish, observe and pay without help from the team.
- **Risks:** the dashboard growing into a visual flow builder, which is out of scope.

## 4. Decision register

| #   | Decision                                                  | Status                 | Recommendation / outcome                                                                                                | Affects                                       |
| --- | --------------------------------------------------------- | ---------------------- | ----------------------------------------------------------------------------------------------------------------------- | --------------------------------------------- |
| 1   | Is RAG in scope (F8)?                                     | open                   | Build in Beta only if two or more design partners ask.                                                                  | `knowledge-base.md`                           |
| 2   | Who pays eval and judge calls under BYOK?                 | open                   | Tenant suites with the tenant key and a cost warning; platform regression with the fake LLM and a CI-only internal key. | `policy-and-guardrails.md`, `byok-and-llm.md` |
| 3   | Who approves sensitive actions: end user or operator?     | open                   | Both, as a per-skill setting; token bound to the end user.                                                              | `skills-and-approvals.md`                     |
| 4   | End-user identity                                         | **decided** (ADR 0010) | Platform-issued end-user token after a signed tenant call.                                                              | `tenancy-and-auth.md`                         |
| 5   | Sync skills only in the MVP, or async too?                | open                   | Sync in MVP, async in F6.                                                                                               | `skills-and-approvals.md`                     |
| 6   | HMAC only, or Ed25519 as well?                            | open                   | HMAC in MVP, Ed25519 optional in Beta.                                                                                  | `skills-and-approvals.md`                     |
| 7   | OpenAI-compatible endpoints with a configurable base URL? | open                   | Yes, only through the egress client.                                                                                    | `byok-and-llm.md`                             |
| 8   | RLS only, or a dedicated tier for big tenants?            | open                   | RLS for all, partition hot tables by tenant, revisit in F9.                                                             | `data-model.md`                               |
| 9   | Message content in traces by default?                     | open                   | Off by default, opt-in per tenant, `_ref` pattern.                                                                      | `observability-and-operations.md`             |
| 10  | Data residency (EU, US, other)?                           | open                   | Decide before F9.                                                                                                       | `data-model.md`, `byok-and-llm.md`            |
| 11  | Own state machine or LangGraph or AI SDK `WorkflowAgent`? | **decided** (ADR 0004) | Own, on PostgreSQL and BullMQ. The AI SDK is only a provider adapter.                                                   | `run-lifecycle.md`                            |
| 12  | API versioning scheme and header name                     | **decided** (ADR 0009) | URI prefix `/api/v1`, no version header; `Deprecation` and `Sunset` on retirement.                                      | `api-contract.md`                             |
| 13  | Own inbox or an external desk for handoff?                | open                   | External desk, Chatwoot as the first connector (F10). Do not build an inbox.                                            | `bots-memory-handoff.md`                      |
| 14  | Plans and modules: how is the product sold?               | open                   | Needed before the entitlements endpoint and `MODULE_DISABLED`.                                                          | `api-contract.md`                             |

Smaller open points live at the end of each topic file (signature scheme, token format, approval expiry, caps and defaults). Decide each in the phase that needs it, in an ADR when it changes a contract.

## 5. ADR status

| ADR  | Subject                                                                   | Status                                                          |
| ---- | ------------------------------------------------------------------------- | --------------------------------------------------------------- |
| 0001 | Record architecture decisions                                             | Accepted                                                        |
| 0002 | Monorepo, TypeScript, hexagonal boundaries                                | Proposed                                                        |
| 0003 | Shared tables with row-level security                                     | Proposed                                                        |
| 0004 | Runs decoupled from HTTP, queue workers                                   | Accepted                                                        |
| 0005 | Provider-independent item log                                             | Proposed                                                        |
| 0006 | MCP target version 2026-07-28                                             | Proposed                                                        |
| 0007 | Idempotency, outbound webhooks (versioning and errors superseded by 0009) | Partly superseded                                               |
| 0008 | No fallback to platform LLM keys                                          | Proposed (the BYOK product rule itself was decided by the user) |
| 0009 | Adopt the team API standard                                               | Accepted                                                        |
| 0010 | End-user identity through platform-issued tokens                          | Accepted                                                        |

Rules that rest on a Proposed ADR are treated as binding in code review, and can change only if the ADR is rejected.

## 6. Claims the research could not verify

These are used with that caveat until confirmed against a primary source:

- The publication date of AI SDK 7.0.0 and a forged-approval vulnerability in an AI SDK 6.x release (secondary sources only).
- The titles of OWASP Agentic items ASI06 to ASI10, and the contents of the OWASP "LLM Top 10 2026".
- Which `@modelcontextprotocol/sdk` version implements spec 2026-07-28.
- Chatwoot's official webhook signature format (third-party sources disagree).
- Limits and timeouts of Voiceflow, Botpress, Lex code hooks and the Rasa action server.
- Whether `halfvec` fits the dimensions of common embedding providers.
- Multilingual guidance, chunking, rerankers, WhatsApp rules, and per-tenant fairness mechanisms (no primary sources gathered).
- The 30-second connector recommendation seen for Copilot Studio (community source) and the long-term status of Azure Bot Service.
