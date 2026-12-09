# 0007. API versioning, errors and idempotency

- **Status:** Partly superseded by [0009](0009-adopt-api-standard.md) (versioning and error format). Idempotency, outbound webhooks and rate-limit headers still apply.
- **Date:** 2026-12-09

## Context

`/api/v1` is a public contract that tenants integrate once. Mistakes here are the most expensive in the project.

## Decision

- **Versioning by date**, the Stripe model: a default version per account and an override per request. The header name `Api-Version` is **our proposal**, not taken from a source. Each outbound webhook endpoint pins its own version, and events are immutable in the version that produced them. v1 is labeled `preview` during Beta.
- **Errors** follow RFC 9457 (`application/problem+json`) with `type`, `title`, `status`, `detail`, `instance`, plus extensions `code` and `fault: tenant | platform`. No stack traces.
- **`Idempotency-Key`** on every POST that creates a message or run: up to 255 characters, UUID v4 recommended, never personal data. The stored response (including 500s) is replayed for 24 hours. Reusing a key with different parameters is an error.
- **Rate limits:** 429 with `Retry-After`. Full `RateLimit-Policy` and `RateLimit` headers in Phase 9, noting they are an IETF draft (draft-12), not an RFC.
- **Outbound webhooks:** Standard Webhooks (`webhook-id`, `webhook-timestamp`, `webhook-signature`), thin payloads under 20 KB, 5-minute timestamp tolerance, separate test and live secrets.

## Consequences

- A retried chat turn never bills the tenant's LLM key twice.
- The `fault` field lets tenants distinguish their own key problems from platform failures.

## Open (decision 12)

Confirm the header name and the date-based scheme before Phase 5 freezes the contract.
