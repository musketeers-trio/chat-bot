# packages/adapters-egress/src/signing

> **Built in:** F3

Standard Webhooks signing.

## What to build

- HMAC-SHA256, base64, over `msg_id.timestamp.payload`. Headers `webhook-id`, `webhook-timestamp`, `webhook-signature`.
- `whsec_` secrets of 24-64 bytes.
- Rotation: sign with the current and previous secret for up to 7 days.
- Ed25519 (`v2a`) as an optional later scheme (decision 6).

## Rules

- `webhook-id` is stable across retries so tenants can use it as an idempotency key.
- Replay window: tolerance 5 minutes. Never 0.

Package guide: [../../README.md](../../README.md)
