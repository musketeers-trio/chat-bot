# API contract

Everything a client can observe: route groups, response and error envelopes, codes, versioning, pagination, idempotency, rate limits, streaming, outbound webhooks and documentation. The team API standard (`docs/standards/01-estandar-api.md`) is normative; the mapping is in ADR 0009. Phase: F2 declares the route tree and the envelope; F5 delivers the contract; F9 completes limits. Status tags are defined in `conventions.md`.

## 1. Route groups (one per audience)

| Group         | Prefix (proposal)   | Audience        | Credential           | Phase |
| ------------- | ------------------- | --------------- | -------------------- | ----- |
| Tenant system | `/api/v1/...`       | `tenant_system` | HMAC-signed request  | F2    |
| End user      | `/api/v1/me/...`    | `end_user`      | End-user token       | F2    |
| Tenant staff  | `/api/v1/staff/...` | `tenant_staff`  | Staff session (open) | F11   |

The audience is derived by the server from the credential. A caller can never ask for one. A token of one audience never reaches another group's routes. (decided)

All paths are `/api/v1/...`, no exceptions. Operational probes `/healthz` (process alive) and `/readyz` (Postgres and Redis reachable) sit outside the API surface and write nothing. (proposal)

Maintenance operations are **never** HTTP routes. They are CLI commands (`observability-and-operations.md`). (decided)

## 2. The envelope (decided)

Success:

```json
{ "data": {}, "meta": { "request_id": "..." } }
```

Collection:

```json
{
  "data": [],
  "meta": {
    "request_id": "...",
    "pagination": { "page": 1, "per_page": 20, "total": 143, "total_pages": 8, "has_more": true }
  }
}
```

Error:

```json
{
  "error": { "code": "RESOURCE_NOT_FOUND", "message": "...", "details": {} },
  "meta": { "request_id": "..." }
}
```

Rules:

- **No `success` flag.** The HTTP code is the result.
- `data` and `error` are mutually exclusive by construction (a union type), not by convention.
- **`meta` is always an object**, even empty. A typed client must never receive `[]` where it expects `{}`.
- **`request_id` is always present**, even `null`.
- Pagination uses **our own names**, not the ORM's.
- Dates are **ISO-8601 with zone**.
- SSE error events carry the same `error` object.
- Never serialize a domain object or a database row. Map to a contract type. List and detail are separate contracts.

## 3. Errors (decided)

One place converts exceptions to responses: the API's central error handler, plus a not-found handler that answers `ENDPOINT_NOT_FOUND`. Routes throw domain errors and never build error bodies.

- The `code` is public contract: stable, English, `SCREAMING_SNAKE`. The `message` is for humans and may change.
- In production never leak an internal message (table names, paths, SQL). `request_id` is the support handle.
- Codes distinguish causes the client resolves differently.
- The same code for causes that must not be told apart (wrong key id, unknown tenant, revoked credential: `INVALID_CREDENTIALS`).
- `details` carries actionable context (`permission`, `attempts_remaining`, allowed values).
- A resource outside the caller's scope is **404**, never 403.

### Code catalogue

| Code                           | HTTP      | Where       | Meaning / when                                                                                         | Status                       |
| ------------------------------ | --------- | ----------- | ------------------------------------------------------------------------------------------------------ | ---------------------------- |
| `VALIDATION_FAILED`            | 422       | API         | Input failed validation. `details` lists fields.                                                       | decided                      |
| `UNAUTHENTICATED`              | 401       | API         | Missing, malformed or expired credential or token.                                                     | decided                      |
| `FORBIDDEN`                    | 403       | API         | Authenticated but lacks the scope. `details.permission`.                                               | decided                      |
| `RESOURCE_NOT_FOUND`           | 404       | API         | No such resource, or outside the caller's scope.                                                       | decided                      |
| `ENDPOINT_NOT_FOUND`           | 404       | API         | No such route.                                                                                         | decided                      |
| `RATE_LIMIT_EXCEEDED`          | 429       | API         | Rate or attempt limit. `Retry-After` header.                                                           | decided                      |
| `NOT_IMPLEMENTED`              | 501       | API         | Declared route not built yet. `details` names the route.                                               | decided                      |
| `INTERNAL_ERROR`               | 500       | API / run   | Our failure.                                                                                           | decided                      |
| `INVALID_CREDENTIALS`          | 401       | API         | Wrong signature, unknown or revoked key id. One code for all.                                          | decided (standard section 3) |
| `IDEMPOTENCY_KEY_REUSED`       | 422       | API         | Same key, different parameters.                                                                        | proposal                     |
| `IDEMPOTENCY_KEY_IN_PROGRESS`  | 409       | API         | Same key while the first request is still running.                                                     | proposal                     |
| `LLM_KEY_MISSING`              | n/a       | Run error   | No usable LLM credential. Tenant acts.                                                                 | proposal                     |
| `LLM_KEY_INVALID`              | 422 / run | API and run | Key rejected by the provider (on registration the API answers 422; at run time it is the run's error). | proposal                     |
| `LLM_QUOTA_EXCEEDED`           | n/a       | Run error   | Provider quota or credit exhausted. Tenant acts.                                                       | proposal                     |
| `LLM_PROVIDER_UNAVAILABLE`     | n/a       | Run error   | Provider down or timing out. Provider acts.                                                            | proposal                     |
| `RUN_LIMIT_EXCEEDED`           | n/a       | Run error   | `maxSteps`, timeout or token budget. `details.limit`.                                                  | proposal                     |
| `POLICY_VIOLATION`             | n/a       | Run error   | A guardrail ended the run.                                                                             | proposal                     |
| `POLICY_RELAXES_GLOBAL`        | 422       | API         | A tenant policy would loosen a global rule.                                                            | proposal                     |
| `MODEL_CAPABILITY_UNSUPPORTED` | 422       | API         | The model cannot run a requested setting.                                                              | proposal                     |
| `APPROVAL_INVALID`             | 422       | API         | Approval token or input hash mismatch.                                                                 | proposal                     |
| `APPROVAL_ALREADY_DECIDED`     | 409       | API         | Replay or second decision.                                                                             | proposal                     |
| `MODULE_DISABLED`              | 403       | API         | Reserved: a module is outside the tenant's plan. `details.module`. Plans are open.                     | open                         |

"Run error" means the code appears in the failed run's `error` object and in the `error` event, not as an HTTP status of the request that created the run.

## 4. Versioning (decided, ADR 0009)

- **URI prefix `/api/v1/`.** No version header, no date versions.
- **Breaking changes:** removing or renaming a field, changing a field's type, changing the meaning of an enum value, making an optional parameter required, changing a success HTTP code.
- **Not breaking:** adding a field, an optional parameter, an enum value (when documented as extensible), or an endpoint.
- **Mandatory clause in the integrator docs:** ignore unknown fields and do not assume a closed set of enum values.
- **Retiring a version:** `Deprecation` and `Sunset` headers (RFC 8594) plus per-client usage logs. Retire only when usage is zero **and** the notice period has passed. Both conditions.
- v1 is labeled `preview` during Beta.

## 5. Pagination and listing

- Offset style with the names `page`, `per_page`, `total`, `total_pages`, `has_more`. (decided)
- Default `per_page` 20. A **maximum page size** is enforced. (cap value proposal: 100)
- Sorting and filtering fields come from an **allow-list**, never free text.
- A multi-value filter accepts three forms: a single value, comma-separated, and an array.
- Catalog values are validated against the catalog, not a list hard-coded in code.
- Fields that form a block (several fields that only make sense together) are validated **as a block**, with mutual requirement.
- No field has a default when omission is dangerous. If the difference between two values decides what a customer can see, the field is required.

## 6. Idempotency (decided)

Required on every create operation that a third party can retry: message and run creation, end-user token creation, skill and credential registration, publish.

| Rule                           | Value                                                                              |
| ------------------------------ | ---------------------------------------------------------------------------------- |
| Header                         | `Idempotency-Key`, up to 255 characters, UUID v4 recommended, never personal data. |
| Stored                         | The response, including 500s, for **24 hours**.                                    |
| Same key, same parameters      | The stored response is replayed. Nothing is created again. No second LLM call.     |
| Same key, different parameters | `IDEMPOTENCY_KEY_REUSED`.                                                          |
| Same key, first still running  | `IDEMPOTENCY_KEY_IN_PROGRESS`. (proposal)                                          |
| Store                          | Durable, in PostgreSQL with expiry. (proposal)                                     |

## 7. Request correlation (decided)

- A global hook, registered on the root instance so it also runs for a routing 404, reads `X-Request-Id` if the client sent one, otherwise generates one.
- The id is returned in the response header and in `meta.request_id`, and attached to every log line and trace.

## 8. Rate limits and attempt limits

- Per audience, with the **tenant inside the key** (a large tenant cannot consume a small tenant's quota, and a bulk load by a third party cannot degrade end users). (decided)
- Over the limit: `429 RATE_LIMIT_EXCEEDED` with `Retry-After`. Basic limits in F5.
- F9 adds the `RateLimit-Policy` and `RateLimit` headers (IETF draft-12, not an RFC) and token-cost units.
- The **authentication-attempt limit is identical to the limit of every other surface** of the product. (decided)
- Reference scale seen in Copilot Studio: about 8,000 messages per minute per environment and 50 to 100 generative-AI requests per minute, with a visible notice to the user when the quota is exhausted. Our own numbers are open (F9). (default)
- End-user tokens have per-token, per-bot and per-IP limits. There are **no anonymous write routes**. (decided)

## 9. Route catalogue (proposal; frozen in the F5 contract review)

F2 declares every route below. Those not yet built answer `501 NOT_IMPLEMENTED` naming the route, so the OpenAPI document and the SDK exist before the logic. Searching for the marker in the code lists pending work. (decided, standard section 13)

### Tenant system (`/api/v1`)

| Method and path                                             | Purpose                                                  | Scope                                    | Phase |
| ----------------------------------------------------------- | -------------------------------------------------------- | ---------------------------------------- | ----- |
| `GET /diagnostics/signature`                                | Signed diagnostic endpoint to check a client integration | any valid credential                     | F2    |
| `POST /end-user-tokens`                                     | Mint an end-user token                                   | `end-user-tokens:create`                 | F2    |
| `DELETE /end-user-tokens/{id}`                              | Revoke                                                   | `end-user-tokens:create`                 | F2    |
| `POST /conversations`                                       | Create a conversation (alias, end-user reference)        | `conversations:write`                    | F5    |
| `GET /conversations`, `GET /conversations/{id}`             | List and read                                            | `conversations:read`                     | F5    |
| `PATCH /conversations/{id}`                                 | Set status (`resolved`, `snoozed`)                       | `conversations:write`                    | F6    |
| `POST /conversations/{id}/messages`                         | Add a message, create a run                              | `conversations:write`                    | F1/F5 |
| `GET /conversations/{id}/messages`                          | List items                                               | `conversations:read`                     | F5    |
| `POST /conversations/{id}/handoff`                          | Request a handoff                                        | `conversations:write`                    | F6    |
| `POST /conversations/{id}/return-to-bot`                    | Return control to the bot                                | `conversations:write`                    | F6    |
| `GET /runs/{id}`                                            | Read a run                                               | `runs:read`                              | F5    |
| `GET /runs/{id}/events`                                     | SSE stream, resumable                                    | `runs:read`                              | F5    |
| `POST /runs/{id}/cancel`                                    | Cancel                                                   | `runs:cancel`                            | F5    |
| `POST /runs/{id}/approvals`                                 | Approve or reject a pending call                         | `approvals:write`                        | F3/F5 |
| `POST /skills`, `GET /skills`, `GET /skills/{id}`           | Register and read skills                                 | `skills:manage`                          | F3    |
| `POST /skills/{id}/versions`                                | New immutable version                                    | `skills:manage`                          | F3    |
| `PATCH /skills/{id}`                                        | Enable or disable                                        | `skills:manage`                          | F3    |
| `POST /mcp-servers` and related                             | Connect MCP servers and re-approve tools                 | `skills:manage`                          | F7    |
| `POST /llm-credentials`, `GET`, `PUT /{id}`, `DELETE /{id}` | Register, list, replace, remove LLM keys                 | `llm-credentials:manage`                 | F2    |
| `POST /bots`, `GET /bots`, `GET /bots/{id}`                 | Bots                                                     | `bots:manage`                            | F2/F6 |
| `PATCH /bots/{id}/draft`                                    | Edit the draft                                           | `bots:manage`                            | F6    |
| `POST /bots/{id}/versions`, `GET /bots/{id}/versions`       | Publish and list versions                                | `bots:manage`                            | F6    |
| `PUT /bots/{id}/aliases/{alias}`                            | Point or split an alias                                  | `bots:manage`                            | F6    |
| `POST /webhook-endpoints` and related                       | Outbound webhook endpoints and resend                    | `webhooks:manage`                        | F5    |
| `GET /usage`                                                | Token and cost report                                    | `runs:read`                              | F2    |
| `GET /audit-log`                                            | The tenant's own audit trail                             | `conversations:read` or dedicated (open) | F9    |
| `POST /knowledge-bases` and related                         | Knowledge bases and documents                            | dedicated (open)                         | F8    |

### End user (`/api/v1/me`)

| Method and path                        | Purpose                                          | Phase |
| -------------------------------------- | ------------------------------------------------ | ----- |
| `POST /me/conversations`               | Start a conversation                             | F5    |
| `GET /me/conversations`                | The user's own conversations                     | F5    |
| `GET /me/conversations/{id}/messages`  | Read items                                       | F5    |
| `POST /me/conversations/{id}/messages` | Add a message, create a run                      | F5    |
| `GET /me/runs/{id}/events`             | SSE stream                                       | F5    |
| `POST /me/runs/{id}/cancel`            | Cancel                                           | F5    |
| `POST /me/runs/{id}/approvals`         | Approve, if the skill's approver is the end user | F5    |

### Tenant staff (`/api/v1/staff`)

Dashboard operations (bots, versions, skills, credentials, policies, transcripts, analytics, billing). Defined in F11.

### Entitlements (standard section 6)

If the product is sold by modules, an endpoint reports the **effective enablement** for the caller (filtered by audience) so clients decide which screens to mount, and a diagnostic command verifies the mapping. A module outside the catalogue is never enabled. Plans and modules are open, so this stays reserved (`MODULE_DISABLED`).

## 10. Streaming

Summary: every event has an `id`; the client resumes with `Last-Event-ID`; the endpoint answers 204 when no stream is active; the last event is `done`; closing the connection never cancels. Full behavior in `run-lifecycle.md` section 14.

## 11. Outbound webhooks (events to tenants)

Asynchronous, distinct from skill calls.

| Item           | Rule                                                                                                                                       |
| -------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| Format         | Standard Webhooks: `webhook-id`, `webhook-timestamp`, `webhook-signature`.                                                                 |
| Payload        | **Thin**, under 20 KB (ids and status; the tenant fetches details by API).                                                                 |
| Events         | `run.completed`, `run.failed`, `run.cancelled`, `run.requires_action`, `conversation.handoff_requested`, `skill.failed`, others as needed. |
| Retry schedule | Immediate, 5 s, 5 min, 30 min, 2 h, 5 h, 10 h, 14 h, 20 h, 24 h, with jitter.                                                              |
| Responses      | `410` disables the endpoint. `429`, `502` and `504` throttle and honor `Retry-After`.                                                      |
| Timeout        | 15 to 30 seconds.                                                                                                                          |
| Resend         | Manual resend of a delivery.                                                                                                               |
| Secrets        | Separate test and live secrets. Rotation with overlap.                                                                                     |
| Versioning     | An endpoint is bound to an API version. Events are immutable within that version.                                                          |
| Network        | Through the egress client.                                                                                                                 |
| Receiving side | Every **inbound** webhook the platform accepts also verifies a signature. (decided, standard section 9)                                    |

## 12. Documentation deliverables (decided, standard section 12)

- OpenAPI derived from the code (from the Zod contracts), never hand-written. A contract test fails if runtime and document differ.
- An executable client collection with the needed variables, automatic credential capture and comments on non-obvious behavior.
- An integrator guide: authentication scheme, examples in at least two languages, the table of error codes with probable causes, the signed diagnostic endpoint, and the "ignore unknown fields" clause.
- The ADRs.
- The SDK (`@chatbot/sdk`) signs requests, adds `Idempotency-Key`, reads the envelope, resumes SSE and verifies webhooks.

## 13. Open items

| Item                                         | Status                                               |
| -------------------------------------------- | ---------------------------------------------------- |
| Route paths and group prefixes               | proposal                                             |
| Page-size cap and default                    | proposal (20 default is from the standard's example) |
| Idempotency store location, in-progress code | proposal                                             |
| Success code for run creation (202)          | proposal                                             |
| Audit log read scope                         | open                                                 |
| Plans and modules, entitlements endpoint     | open                                                 |
