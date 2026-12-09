# packages/adapters-persistence/src/redis

Redis-backed pieces that are not the queue (the queue lives in `adapters-queue`).

```
redis/
  event-bus/    per-run Streams with sequential ids, replay for SSE   (F1)
  rate-limit/   counters for limits and quotas                         (F5 basic, F9 full)
```

Redis must run with `maxmemory-policy noeviction`. The root `docker-compose.yml` sets it.

Package guide: [../../README.md](../../README.md)
