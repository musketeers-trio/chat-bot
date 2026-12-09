# @chatbot/worker

The background process that executes runs, delivers webhooks and resumes paused runs.

|                 |                                                                                               |
| --------------- | --------------------------------------------------------------------------------------------- |
| **Layer**       | Outermost. Composition root for the worker process                                            |
| **Built in**    | F1 (composition, run processor), F3 (skills wiring), F5 (webhook delivery), F6 (async resume) |
| **May import**  | Everything except `apps/api`                                                                  |
| **Imported by** | Nothing                                                                                       |

## Structure

```
src/
  composition/  wiring of adapters for the worker
  config/       validated environment configuration
  processors/   one thin processor per queue
```

## How to implement

1. **Run processor (F1).** Receives `{ runId }`, calls `executeRun`. All logic lives in `application`; the processor only translates the queue job into a call and a result.
2. **Composition.** Queue, persistence, LLM, skills, egress, crypto and observability adapters. The worker is the only process that decrypts tenant LLM keys, and only for the call in progress.
3. **Graceful shutdown.** On SIGTERM stop taking jobs, finish or release the current one, then close Postgres and Redis.
4. **F5.** `webhook-delivery` processor using the retry schedule from `adapters-egress`.
5. **F6.** Processor that resumes a paused run on a signed async-skill callback.
6. **Observability.** Start the OpenTelemetry bootstrap first; every job is a span linked to the run.

## Rules

- Handlers are idempotent: BullMQ may deliver a job twice.
- Must not import `apps/api`.
- No `process.env` outside `config/`.

## Done when (F1)

- `docker compose up`, then start the worker, enqueue a run with the fake LLM, and the run completes with a full trace in Jaeger.
- Killing the worker mid-run and restarting it completes the run without repeating an effect.
