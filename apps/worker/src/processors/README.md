# apps/worker/src/processors

> **Built in:** F1, F5, F6

Queue processors.

## What to build

- F1: `run` processor calling `executeRun`.
- F5: `webhook-delivery` processor.
- F6: async-skill callback resume.

## Rules

- Each processor is a thin shell. Logic lives in `application`.
- Graceful shutdown: stop taking jobs, finish or release current ones.

Package guide: [../../README.md](../../README.md)
