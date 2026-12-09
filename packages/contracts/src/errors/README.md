# packages/contracts/src/errors

> **Built in:** F5 (shape fixed earlier, in F2, with the first endpoint)

The single error envelope and the registry of error codes (ADR 0009, team API standard sections 2 and 3).

## What to build

- The error body: `{ "error": { "code": "...", "message": "...", "details": { } }, "meta": { "request_id": "..." } }`. `data` and `error` are mutually exclusive by construction (a union type), not by convention.
- Registry of stable codes in `SCREAMING_SNAKE`. Mandatory: `VALIDATION_FAILED` 422, `UNAUTHENTICATED` 401, `FORBIDDEN` 403, `RESOURCE_NOT_FOUND` 404, `ENDPOINT_NOT_FOUND` 404, `RATE_LIMIT_EXCEEDED` 429, `NOT_IMPLEMENTED` 501, `INTERNAL_ERROR` 500.
- Platform codes that separate causes the client resolves differently, for example `LLM_KEY_MISSING`, `LLM_KEY_INVALID`, `LLM_QUOTA_EXCEEDED` (the tenant fixes it), `IDEMPOTENCY_KEY_REUSED`, `INVALID_CREDENTIALS` (one code for wrong key id, unknown tenant and revoked credential).
- `details` carries actionable context: `permission` in a 403, `attempts_remaining` where it applies, the allowed values when a choice does not exist.
- The same `error` object is used for SSE error events.

## Rules

- The `code` is public contract: stable, English. The `message` is for humans and may change or be translated.
- Never leak an internal message in production (table names, paths, SQL). `meta.request_id` is how support correlates with logs.
- Out-of-scope resources answer 404, not 403, so a 403 never confirms that an id exists.
- Only one place converts exceptions to responses (the API's central error handler). Routes throw; they never build an error body.

Package guide: [../../README.md](../../README.md)
