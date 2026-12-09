# packages/sdk/src/client

> **Built in:** F5

Typed API client generated from `contracts`.

## What to build

- Methods for conversations, messages, runs, approvals, skills, credentials.
- Automatic `Idempotency-Key` on POSTs. Retries with backoff on 429 and 5xx.
- Error classes built from the standard envelope: `code`, `message`, `details`, `meta.request_id`.
- Signs every request with HMAC (key id, timestamp, body hash). The secret never travels (ADR 0009).

## Rules

- Web-standard `fetch`. No heavy dependencies.

Package guide: [../../README.md](../../README.md)
