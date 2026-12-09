# @chatbot/adapters-queue

BullMQ implementation of `RunQueue`, plus the queues for outbound webhooks and async-skill callbacks.

|                 |                                                                                              |
| --------------- | -------------------------------------------------------------------------------------------- |
| **Layer**       | Adapter                                                                                      |
| **Built in**    | F1 (runs), F5 (webhook delivery queue), F6 (async-skill resume), F9 (per-tenant concurrency) |
| **May import**  | `@chatbot/domain`, `@chatbot/ports`, `bullmq`, `ioredis`                                     |
| **Imported by** | `apps/api` (enqueue), `apps/worker` (process)                                                |

## Structure

```
src/
  bullmq/   queue and worker wrappers
```

## How to implement

1. **Queue `runs` (F1).** `jobId = runId`, so enqueueing the same run twice is a no-op. Payload is ids only, never secrets or message content.
2. **Worker wrapper.** Concurrency from config, graceful shutdown (stop taking jobs, finish or release the current one), stalled-job recovery, bounded retries.
3. **Handlers are idempotent.** A job may run twice. The run engine's persist-then-act rule makes that safe; this package must not assume exactly-once.
4. **F5.** A separate `webhook-delivery` queue driven by the retry schedule in `adapters-egress`.
5. **F6.** Resume a paused run when a signed async-skill callback arrives.
6. **F9.** Per-tenant concurrency so one noisy tenant cannot starve the others. No primary source was gathered for the exact mechanism; evaluate options (BullMQ features, sharded queues, fair scheduling) during F9 and record the result in an ADR.

## Rules

- Redis `maxmemory-policy` must be `noeviction`.
- Never log job payloads that could contain tenant data.

## Testing

Run the `RunQueue` contract suite from `@chatbot/ports/testing` against Redis (`pnpm infra:up`). Add a test that kills a worker mid-job and checks the job is picked up again.

## Done when (F1)

- Enqueue is idempotent by run id.
- A job interrupted by a worker crash is retried and completes.
