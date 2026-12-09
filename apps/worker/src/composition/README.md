# apps/worker/src/composition

> **Built in:** F1

Worker composition root.

## What to build

- Wire the adapters the worker needs: queue, persistence, LLM, skills, egress, crypto, observability.
- Same rule as the API: this is where adapters meet use cases.

## Rules

- The worker is the only process allowed to decrypt tenant LLM keys.

Package guide: [../../README.md](../../README.md)
