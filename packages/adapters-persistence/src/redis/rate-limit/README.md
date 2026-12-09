# packages/adapters-persistence/src/redis/rate-limit

> **Built in:** F5 (basic), F9 (full)

Counters for limits and quotas.

## What to build

- Per audience, with the tenant inside the key, so a large tenant cannot consume a small one's quota. `429 RATE_LIMIT_EXCEEDED` with `Retry-After` (ADR 0009).
- F9: `RateLimit-Policy` and `RateLimit` headers (IETF draft, not an RFC yet) and token-cost units.

## Rules

- End-user tokens get per-token, per-bot and per-IP limits: abuse spends the tenant's own LLM money. There are no anonymous write routes (ADR 0009).
- The authentication-attempt limit must equal the limit of every other surface of the product.

Package guide: [../../../README.md](../../../README.md)
