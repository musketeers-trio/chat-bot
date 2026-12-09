# packages/adapters-queue/src/bullmq

> **Built in:** F1, F5, F6, F9

BullMQ implementation of `RunQueue`.

## What to build

- Queue `runs`: `jobId = runId` so enqueue is idempotent.
- Worker with graceful shutdown, stalled-job recovery and bounded retries.
- F5: `webhook-delivery` queue with the retry schedule. F6: resume on a signed async-skill callback.
- F9: per-tenant concurrency limits so one noisy tenant cannot starve the others (no primary source gathered yet; evaluate during F9).

## Rules

- A job may run twice. The run engine's persist-then-act rule makes that safe.
- Do not put secrets in job payloads. Pass ids only.

Package guide: [../../README.md](../../README.md)
