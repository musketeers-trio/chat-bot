# packages/adapters-skills/src/http-webhook

> **Built in:** F3

Executes an HTTP skill.

## What to build

- Build the request: JSON body, signed headers (via `WebhookSigner`), end-user identity inside the signed body (ADR 0010).
- Call through `EgressHttpClient`. Timeout 5 s per attempt (up to 30 s), one retry on timeout, dropped connection or 5xx, never on 4xx.
- Cap the response at 64 KiB and truncate with a notice to the model.
- Validate the response against the skill's output schema.
- Circuit breaker per skill and per tenant.

## Rules

- Every failure becomes a typed `skill.error.*` the model can read.
- A 3xx is a failure (redirects are off).

Package guide: [../../README.md](../../README.md)
