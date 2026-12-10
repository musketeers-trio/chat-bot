# Overview

What the application is, who uses it, what is in scope, and the whole journey of one message from first request to final event. Every step links to the file that holds its detail.

## What the app is

A platform that lets a **tenant** (a custom-software company) give its own application a conversational assistant without building the assistant itself.

- The tenant describes what its app can do as **skills** (name, description, input schema, an endpoint).
- The tenant configures a **bot** (prompt, model, skills, policy) and publishes versions of it.
- The tenant's backend calls our API. The platform runs the conversation: it calls the tenant's own LLM, decides when a skill is needed, calls the skill, asks for human approval when a skill is sensitive, and streams the answer.
- The tenant pays its LLM provider directly with its own keys (**BYOK**). The platform charges for the platform, not for tokens.

## Actors

| Actor                 | What it is                                                                                     | How it talks to us                                     |
| --------------------- | ---------------------------------------------------------------------------------------------- | ------------------------------------------------------ |
| **Platform operator** | Us. Creates tenants, runs maintenance commands, owns global policy.                            | CLI commands (no maintenance over HTTP).               |
| **Tenant system**     | The tenant's backend. Registers skills and credentials, publishes bots, creates conversations. | HMAC-signed requests (audience `tenant_system`).       |
| **Tenant staff**      | People at the tenant using the dashboard. Arrives in F11.                                      | Staff sessions (audience `tenant_staff`, F11).         |
| **End user**          | The tenant's customer who chats. Not a platform account.                                       | End-user token (audience `end_user`).                  |
| **Skill endpoint**    | The tenant's HTTP endpoint that performs a capability. Called by us.                           | We call it with a signed request.                      |
| **MCP server**        | A tenant's MCP server used as a skill source (F7).                                             | We call it as an MCP client.                           |
| **LLM provider**      | Anthropic or OpenAI at first. Billed to the tenant.                                            | We call it with the tenant's key.                      |
| **Human agent**       | A tenant employee who takes over a conversation (handoff).                                     | Through the tenant's own desk, signaled by API/events. |

## In scope and out of scope

| Phase range | In scope                                                                      |
| ----------- | ----------------------------------------------------------------------------- |
| F0-F5 (MVP) | Runs, BYOK, HTTP skills with approval, policies, evals, public API, SSE, SDK. |
| F6-F8       | Bot versions, memory, handoff, MCP, optional knowledge base.                  |
| F9 (GA)     | Limits, retention, audit, load, security review, deployment.                  |
| F10-F11     | Channels (widget, Telegram, WhatsApp), dashboard, analytics, billing.         |

Out of scope: tools that execute model-written code, multi-agent conversations (agent-to-agent), a visual flow builder, an inbox for human agents (recommended: integrate an external desk; decision 13 is open), anonymous write routes.

## The core concepts

| Concept               | One line                                                                          | Detail file                |
| --------------------- | --------------------------------------------------------------------------------- | -------------------------- |
| Tenant                | The customer company. The isolation boundary.                                     | `tenancy-and-auth.md`      |
| Signing credential    | How a tenant system proves itself: key id plus a secret that never travels.       | `tenancy-and-auth.md`      |
| End-user token        | Short-lived token our API issues when the tenant backend vouches for a user.      | `tenancy-and-auth.md`      |
| LLM credential        | The tenant's own provider key, stored encrypted.                                  | `byok-and-llm.md`          |
| Bot / version / alias | A configured assistant, its immutable snapshots, and the pointers to them.        | `bots-memory-handoff.md`   |
| Conversation / item   | One thread and its provider-independent append-only log.                          | `run-lifecycle.md`         |
| Run / step / event    | One execution of the agent loop, its model calls, and its numbered notifications. | `run-lifecycle.md`         |
| Skill / tool call     | A tenant capability and the model's request to use it.                            | `skills-and-approvals.md`  |
| Approval              | A human decision on a sensitive tool call.                                        | `skills-and-approvals.md`  |
| Policy / guardrail    | Global rules, tenant restrictions, and the checks that enforce them.              | `policy-and-guardrails.md` |
| Memory                | Scoped data remembered across turns or sessions.                                  | `bots-memory-handoff.md`   |
| Handoff               | Passing a conversation to a human.                                                | `bots-memory-handoff.md`   |

## Setup journey (once per tenant, before any chat)

1. The operator creates the tenant and records it in the audit log. (`tenancy-and-auth.md`, onboarding)
2. A signing credential (key id plus secret) is issued for `test` and for `live`. The secret is shown once.
3. The tenant system registers its LLM credential. We validate it with a live call before storing it encrypted. (`byok-and-llm.md`)
4. The tenant registers skills. Each skill version is validated against the strict schema rules. (`skills-and-approvals.md`)
5. The tenant creates a bot, writes its draft (prompt, model, allowed skills, policy), and the model is checked against the model's capabilities. (`bots-memory-handoff.md`)
6. The tenant publishes a bot version and points an alias at it.
7. The tenant configures outbound webhook endpoints, if it wants events pushed. (`api-contract.md`)

## The journey of one message

Happy path, with the branches named. Numbers match the interactive map.

| #   | Step                                                                                                                                                               | Detail                                                        |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------- |
| 1   | The end user types in the tenant's app. For a browser or widget the tenant backend first asked us for an end-user token (a signed call).                           | `tenancy-and-auth.md`                                         |
| 2   | The tenant app calls `POST` messages with a signature or end-user token, plus an `Idempotency-Key`.                                                                | `api-contract.md`                                             |
| 3   | The API authenticates, derives audience and tenant, opens the tenant transaction, rate-limits, validates, checks idempotency, resolves scope.                      | `tenancy-and-auth.md`, `data-model.md`                        |
| 4   | Handoff gate: if a human owns the conversation, store the message, emit an event, stop. No run is created.                                                         | `bots-memory-handoff.md`                                      |
| 5   | The API stores the user message item, creates the run in `queued` pinned to the bot version, enqueues it, and answers at once with the run.                        | `run-lifecycle.md`                                            |
| 6   | The app opens the event stream. If the connection drops, it resumes with `Last-Event-ID` and loses nothing.                                                        | `run-lifecycle.md`                                            |
| 7   | A worker takes the job and moves the run to `in_progress`. It loads the pinned bot version, the policy and the context.                                            | `run-lifecycle.md`                                            |
| 8   | Input guardrails and hooks run. A violation ends the run with a defined result.                                                                                    | `policy-and-guardrails.md`                                    |
| 9   | The worker decrypts the tenant's LLM key (in memory only) and calls the provider. Tokens stream out as `message.delta` events.                                     | `byok-and-llm.md`                                             |
| 10  | If the model asks for a skill: per-tool guardrail, then the approval check. A sensitive call pauses the run in `requires_action` until a valid approval arrives.   | `skills-and-approvals.md`                                     |
| 11  | The skill executor calls the tenant endpoint through the egress client with a signed request, a timeout, and at most one retry. Failures become `tool.error` data. | `skills-and-approvals.md`                                     |
| 12  | The result returns to the model as `tool_result` data. Steps 9 to 11 repeat until a final answer or a stop condition.                                              | `run-lifecycle.md`                                            |
| 13  | Output guardrails run. The step, usage and cost are stored and the trace is closed.                                                                                | `policy-and-guardrails.md`, `observability-and-operations.md` |
| 14  | The run ends (`completed`, `failed` or `cancelled`). The stream sends the final events and `done`. A signed outbound webhook tells the tenant.                     | `run-lifecycle.md`, `api-contract.md`                         |

Branches: the user or tenant cancels (`run-lifecycle.md`); the approval is rejected or expires (`skills-and-approvals.md`); a limit is reached (`run-lifecycle.md`); the tenant key is invalid or out of quota (`byok-and-llm.md`); the worker dies mid-run and another resumes it without repeating effects (`run-lifecycle.md`).

## What every response and every event guarantees

- One envelope for success and one for errors, each with `meta.request_id`.
- A stable error `code` that tells the tenant what to do.
- Nothing from another tenant, ever.
- No secret of any kind.

## Open questions at the overview level

| Item                                                | Status | Where it is handled       |
| --------------------------------------------------- | ------ | ------------------------- |
| Plans and modules (what is sold, per-module access) | open   | `phases-and-decisions.md` |
| Data residency (EU, US, other)                      | open   | `phases-and-decisions.md` |
| Whether the knowledge base (RAG) is in scope        | open   | `knowledge-base.md`       |
