# apps/api/src/plugins

> **Built in:** F2, F5, F9

Fastify plugins (cross-cutting concerns).

## What to build

- F2: auth (HMAC signature to audience, tenant and scopes), global request-id hook.
- F5: idempotency, central error and not-found handlers (ADR 0009 envelope), basic rate limits, OpenAPI.
- F9: full RateLimit headers, abuse detection on public endpoints.

## Rules

- Plugins carry no business logic.

Package guide: [../../README.md](../../README.md)
