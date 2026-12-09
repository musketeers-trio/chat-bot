# @chatbot/contracts

The public, versioned shapes that cross the platform boundary: REST bodies, SSE events, outbound webhooks, skill-call payloads and error problems. Zod schemas.

|                 |                                                                                          |
| --------------- | ---------------------------------------------------------------------------------------- |
| **Layer**       | Public edge                                                                              |
| **Built in**    | F1 (internal event shapes), F3 (skill-call payloads), F5 (REST, events, errors, OpenAPI) |
| **May import**  | `zod` only. Nothing internal.                                                            |
| **Imported by** | `sdk`, `apps/api`                                                                        |

## Responsibility

Be the single source of truth for what tenants see. Validation, TypeScript types and the OpenAPI document are all derived from these schemas.

## Structure

```
src/
  v1/        request and response schemas per resource
  events/    SSE and outbound-webhook event payloads
  errors/    standard error envelope and code registry
  webhooks/  skill-call request and response, signature header names
```

## How to implement

1. Add `zod` (exact version, check npm first) when F3 begins; the skill-call payload (`data`, `state_updates`, `messages`) is the first schema.
2. Build the OpenAPI generator in F5 and publish the document from CI. Add a **contract test** that fails if the runtime and the document disagree.
3. Keep schemas **tolerant on read**: unknown fields are ignored, so tenants and we can add fields without breaking each other.
4. Map to and from `domain` in `apps/api`, never here. Public shapes must not change because an internal type was refactored.
5. Version by URI prefix `/api/v1`, with `Deprecation` and `Sunset` headers when retiring a version (ADR 0009). Events are immutable in the version that produced them.

## Rules

- Do not import `domain`. This is the reason the package exists.
- Never put stack traces or internal ids in error bodies. Errors carry a stable `code`, a human `message` and actionable `details` (ADR 0009).
- Success and error share one envelope: `{ data, meta }` or `{ error, meta }`. `meta` is always an object and `meta.request_id` is always present (may be `null`). No `success` flag. Dates are ISO-8601 with zone.

## Done when (F5)

- A design partner integrates with only the generated OpenAPI and the SDK.
- Contract tests prove runtime and OpenAPI match.
