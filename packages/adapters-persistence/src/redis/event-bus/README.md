# packages/adapters-persistence/src/redis/event-bus

> **Built in:** F1

Redis-backed `EventBus`.

## What to build

- Redis Streams per run with sequential ids; replay from `Last-Event-ID`.
- Trim by age or length after the run ends.

## Rules

- Redis must run with `maxmemory-policy noeviction` (BullMQ requirement). The compose file sets it.

Package guide: [../../../README.md](../../../README.md)
