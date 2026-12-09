# @chatbot/api

The public HTTP API (Fastify). Authenticates, validates, calls one use case per request, streams events.

|                 |                                                                                                  |
| --------------- | ------------------------------------------------------------------------------------------------ |
| **Layer**       | Outermost. Composition root for the web process                                                  |
| **Built in**    | F2 (config, composition, auth), F5 (routes, SSE, idempotency, errors, OpenAPI), F9 (full limits) |
| **May import**  | Everything except `apps/worker`                                                                  |
| **Imported by** | Nothing                                                                                          |

## Structure

```
src/
  composition/  the only place that wires adapters to ports to use cases
  config/       validated environment configuration
  plugins/      cross-cutting Fastify plugins
  routes/       /api/v1 routes, one group per audience
  sse/          streaming endpoints
```

## How to implement

1. **Config (F2).** One schema validating every variable at startup (see `.env.example`). Nothing else reads `process.env`. Fail fast; in production refuse the local KEK.
2. **Composition (F2).** Build adapters, then use cases, return a container. Keep it boring and explicit; no DI framework needed.
3. **Auth plugin (F2).** Verifies the HMAC request signature (constant-time, every candidate secret, grace window). The audience and tenant come from the credential, never from the request. Every request runs inside `withTenant`, so RLS applies. Three audiences, three route groups: tenant system, tenant staff, end user. One token, one audience.
4. **Routes (F5).** Under `/api/v1` (declare the whole tree early with `501 NOT_IMPLEMENTED` stubs naming the route): conversations, messages, runs, approvals, skills, credentials, bots, versions, aliases. Each handler validates with a `contracts` schema, calls one use case, maps the result. Routes never touch a repository.
5. **Creating a message or run requires `Idempotency-Key`** (255 chars max, stored 24 h). A retry must not call the LLM or a skill twice.
6. **Errors (ADR 0009).** One error handler and one not-found handler produce `{ error: { code, message, details }, meta: { request_id } }`. Routes throw domain errors and never build error bodies. Codes are stable `SCREAMING_SNAKE`; internal messages never leak in production. A resource outside the caller's scope is 404, not 403.
7. **SSE.** `GET /api/v1/runs/{id}/events` replays from `Last-Event-ID`, then follows; 204 when no stream is active. Final event `done`. `POST /api/v1/runs/{id}/cancel` is the only way to stop generation.
8. **Version by URI prefix** `/api/v1`, with `Deprecation` and `Sunset` headers when retiring a version (ADR 0009). OpenAPI generated from `contracts`, with a contract test against the runtime.
9. **Limits.** Basic per-key and per-tenant limits in F5 (429 plus `Retry-After`); the full `RateLimit` headers and abuse protection for public endpoints in F9.
10. **Health.** `/healthz` (process alive) and `/readyz` (Postgres and Redis reachable).

## Rules

- No business logic in routes or plugins.
- The request-id hook is registered on the root instance so it also runs for routing 404s, and it honors the client's `X-Request-Id` if sent.
- No maintenance endpoints over HTTP: rotations and backfills are CLI commands.
- End-user tokens are issued by `POST /api/v1/end-user-tokens` in the tenant-system route group (ADR 0010). The end-user route group accepts only those tokens, and anything outside the user's own data is 404.
- Never serialize a domain object or database row. Map to a contract type; list and detail are separate contracts.
- Minimum tests (standard section 11): cross-user and cross-tenant access, cross-audience access, success and error share the envelope, every security rule of sensitive flows.
- The API never decrypts LLM credentials. Only the worker does.
- Must not import `apps/worker`. They communicate through the queue and the event bus.

## Done when (F5)

- A design partner integrates a bot with two skills.
- Repeating a POST with the same `Idempotency-Key` makes no second LLM call.
- Dropping and resuming the SSE stream loses no events.
