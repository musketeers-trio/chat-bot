# 0004. Runs are decoupled from HTTP and executed by queue workers

- **Status:** Accepted (decision 11, 2026-12-09)
- **Date:** 2026-12-09

## Context

A chat turn may call the model several times, call tenant skills, and wait for a human to approve an action. The reference frameworks (OpenAI Agents SDK, Vercel AI SDK, LangGraph) all model approval as a paused, persisted, resumable run, not as a flag on a tool.

## Decision

- Every incoming message creates a **run** and returns its id immediately. A BullMQ worker executes the loop. The LLM never runs inside the HTTP request.
- A run is a state machine: `queued -> in_progress -> requires_action <-> in_progress -> completed | failed | cancelled`.
- Events are published per run with sequential ids. SSE replays from `Last-Event-ID`.
- Disconnecting a client does not cancel a run. Cancel is `POST /api/v1/runs/{id}/cancel`.
- Steps are persisted before their side effects, keyed by `runId + stepIndex + callId`, so a job executed twice does not repeat an effect.
- Approvals are server-side records, consumed exactly once, with signed tokens bound to tool name, `callId` and input hash.

## Consequences

- Needs Redis (queue and event bus) from the first phase.
- Handlers must be idempotent. LangGraph, for comparison, re-runs a node from the start on resume.

## Decision 11 (closed)

Chosen: our own state machine on PostgreSQL and BullMQ. LangGraph and the AI SDK `WorkflowAgent` were considered and rejected. Reasons: BYOK and per-tenant bot versions need control of the persisted shape, and LangGraph re-runs a node from the start on resume, so effects before a pause must be idempotent anyway. The AI SDK stays a provider adapter only.
