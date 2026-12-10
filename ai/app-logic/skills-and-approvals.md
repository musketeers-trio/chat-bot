# Skills and approvals

What a skill is, how it is registered, how it is executed safely, how sensitive calls wait for a human, and how MCP servers and slow skills fit. Phase: F3 (HTTP skills, egress, signing, approvals, mock), F6 (async skills), F7 (MCP).

Status tags are defined in `conventions.md`. The run loop that calls skills is in `run-lifecycle.md`.

## 1. The model

A **skill** is a capability the tenant exposes: "look up an order", "book an appointment". The model decides when to call it. A **skill version** is its immutable definition.

| Field                    | Meaning                                                                                        |
| ------------------------ | ---------------------------------------------------------------------------------------------- |
| slug and tool name       | Stable identifiers. The name shown to the model is `skillSlug__toolName`.                      |
| description              | What the **model reads** to choose the skill. Quality here decides whether the bot picks well. |
| input schema             | JSON Schema for the arguments.                                                                 |
| output schema            | Optional JSON Schema for the response `data`.                                                  |
| approval policy          | `always`, `never`, or a predicate over the arguments (section 9).                              |
| endpoint per environment | Different URL (and secret) for `test` and `live`.                                              |
| timeout                  | Default 5 s, configurable up to 30 s.                                                          |
| idempotent flag          | Whether the endpoint is safe to retry.                                                         |
| enabled                  | Can be switched off without deleting. A disabled skill is never offered to the model.          |
| version                  | Immutable. Editing creates a new version.                                                      |

A bot **allowlists** skills and pins their versions. A skill is never visible to every bot. (decided)

## 2. Registering a skill (step by step)

1. The tenant system posts the skill (scope `skills:manage`, `Idempotency-Key`).
2. Validate the slug (unique for the tenant) and the tool name against `^[a-zA-Z0-9_-]{1,128}$`. Reject collisions of the exposed name. Keep a reverse map from exposed name to skill.
3. Validate the input schema against the **strictest dialect**: `additionalProperties: false`, every property listed in `required`, optional ones expressed as a union with `null`. A schema that cannot be expressed that way is rejected at registration, not at run time. (default)
4. Lint the description. Warn when it is shorter than about three sentences. Guidance: say what it does, when to use it and when not to. (default)
5. Validate the URLs: HTTPS only, and pre-check them with the egress rules (section 8). The same check runs again on every call, because DNS can change.
6. Create `SkillVersion` 1. Write an audit row.
7. Respond with the skill. The secret used to sign calls is shown once.

Changing the schema, description, URL or approval policy creates a new version. Existing bot versions keep the old pinned version until the tenant publishes a new bot version.

## 3. What the model is offered

- Only the bot's allowlisted, enabled skills, at their pinned versions.
- In a **stable order**, to protect the provider's prompt cache.
- With sanitized names and strict schemas, normalized per provider (`byok-and-llm.md` section 10).
- A warning when a bot passes about 20 tools in a turn. Large catalogs may use deferred loading where the capability matrix allows. (default)

## 4. Executing an HTTP skill (step by step)

Triggered from step 13 of the worker loop (`run-lifecycle.md`).

1. Resolve the pinned skill version and the environment: `live` uses the live URL, `test` may use the mock (section 12).
2. **Validate the model's arguments** against the input schema before calling. If invalid, return a `tool.error` (`skill.error.schema`, direction input) so the model can correct itself. No network call is made.
3. Build the request (section 6) and sign it (section 7).
4. Send through the **egress client** (section 8): HTTPS only, validated IP pinned, no redirects.
5. Timeout per attempt: 5 s by default, up to 30 s.
6. Read the response with a **cap of 64 KiB**. If exceeded, truncate and tell the model it was truncated. (default)
7. Interpret the status:
   - 2xx: parse and continue.
   - 3xx: failure (redirects are off).
   - 4xx: fails immediately, no retry.
   - 5xx, timeout or dropped connection: **one retry**, only if the skill is flagged idempotent. (default)
8. Validate the parsed `data` against the output schema if one is declared. Read **tolerantly**: ignore unknown fields.
9. Apply the circuit breaker (per skill and per tenant): after repeated failures the circuit opens and calls fail fast with a named error until it recovers. (thresholds open)
10. Return the result to the loop: `data`, optional `state_updates`, optional `messages`.

Worst-case latency is roughly twice the timeout plus backoff. A tenant that needs long operations uses the async pattern (section 11).

## 5. Failures are named data for the model

A failing skill never crashes the run. The loop stores a `tool_result` that is a `tool.error`, emits the `tool.error` event, and lets the model decide what to do. Retry caps per tool and per run bound the loop.

| Named error            | When                                                                                      | Status   |
| ---------------------- | ----------------------------------------------------------------------------------------- | -------- |
| `skill.error.timeout`  | No answer within the timeout, after the allowed retry.                                    | default  |
| `skill.error.http`     | Non-2xx, 3xx, connection failure, circuit open (`details.reason`).                        | default  |
| `skill.error.schema`   | Arguments (input) or response (output) violate the declared schema (`details.direction`). | default  |
| `skill.error.rejected` | The approval was rejected or the policy forbade the call.                                 | proposal |
| `skill.error.blocked`  | The egress client refused the destination.                                                | proposal |

The text given to the model must be useful ("the order service did not answer in 5 seconds") and must not leak internal detail.

## 6. What a skill receives

An HTTPS `POST` with a JSON body and signed headers. Body fields (proposal, frozen in the F3 contract review):

| Field                       | Meaning                                                                                                     |
| --------------------------- | ----------------------------------------------------------------------------------------------------------- |
| `call_id`                   | The tool call id.                                                                                           |
| `skill`, `version`          | Which skill and version.                                                                                    |
| `arguments`                 | The validated arguments.                                                                                    |
| `end_user`                  | `{ id, attributes }` — the identity vouched for by the tenant backend. Platform-signed. (decided, ADR 0010) |
| `conversation_id`, `run_id` | Correlation.                                                                                                |
| `mode`                      | `test` or `live`.                                                                                           |
| session variables           | Persisting session attributes the skill may need. Per-turn request attributes are kept separate. (default)  |

A skill must read the body tolerantly and verify the signature before trusting anything, `end_user` included.

## 7. Signing (Standard Webhooks, decided)

| Item         | Rule                                                                                            |
| ------------ | ----------------------------------------------------------------------------------------------- |
| Headers      | `webhook-id`, `webhook-timestamp`, `webhook-signature`.                                         |
| Signature    | HMAC-SHA256, base64, over `msg_id.timestamp.payload`.                                           |
| Secrets      | `whsec_` prefix, 24 to 64 bytes.                                                                |
| `webhook-id` | **Stable across retries**, so the tenant can use it as an idempotency key.                      |
| Tolerance    | The receiving side rejects timestamps older than 5 minutes. Never 0.                            |
| Rotation     | Sign with the current and the previous secret for up to 7 days.                                 |
| Separation   | Different secrets for `test` and `live`.                                                        |
| Ed25519      | Optional later scheme (`v2a`). (open, decision 6; recommendation: HMAC in MVP, Ed25519 in Beta) |
| Verification | The SDK ships a `verifyWebhook` helper. Evaluate the official `standardwebhooks` package first. |

Where the secret lives (per skill or per tenant) is a proposal: one per skill and mode.

## 8. Outbound traffic: the egress client (decided)

Every call to a URL controlled by a tenant goes through one client. This covers skills, MCP and its OAuth discovery, outbound event webhooks and custom LLM base URLs.

1. HTTPS only.
2. Resolve **both A and AAAA** records and validate every address.
3. **Connect to the validated IP**, keeping Host and SNI. Checking the hostname separately does not stop DNS rebinding.
4. Redirects are disabled. A 3xx is a failure.
5. Block at least: loopback, RFC1918 private ranges, link-local, `169.254.169.254`, `metadata.google.internal`, `fd00:ec2::254`, ULA, and IPv4-mapped IPv6 after canonicalization.
6. Apply the same policy on every retry.
7. In production route traffic through an **egress proxy** in a private subnet.
8. A refused destination produces `skill.error.blocked` and an audit-worthy log line.

## 9. Approvals

An approval is a human decision on a sensitive tool call. In this app it is a **state of the run** (`requires_action`), not a flag on the tool. (decided)

**Policy per skill:** `always`, `never`, or a predicate over the arguments (for example "amount above a threshold"). The predicate language is open. The tenant policy can only make approval stricter, never looser. The policy is evaluated per request using the current tenant policy.

**Fail closed:** if the arguments cannot be interpreted, ask for approval. MCP annotations such as `readOnlyHint` never decide whether approval is needed.

**Creating a pending approval (worker)**

1. Record: run, call id, skill, skill version, **hash of the input**, status `pending`, expiry (open), who may decide.
2. Create a **signed approval token** (HMAC) bound to the tool name, the call id and the input hash. (default)
3. Move the run to `requires_action` and emit `run.requires_action` with what needs deciding, including the exact arguments, so the person sees what they approve.
4. End the job.

**Deciding (API)**

1. The decision arrives on the run's approvals endpoint with the call id, `approve` or `reject`, and the token.
2. Authenticate. Check that the caller may decide this skill (approver policy below).
3. Verify the token and that call id, tool and input hash still match the stored record.
4. **Consume** the approval with an atomic update that only succeeds while it is `pending`. A second use fails. Pending approvals live **on the server**; client-held serialized state is never trusted. (decided)
5. Write an audit row.
6. Resume the run (`run-lifecycle.md` section 8).

**On resume (worker)**: re-evaluate the policy (it may have changed), then execute (approved) or return a rejection as data (rejected).

| Case                         | Result                                                                            |
| ---------------------------- | --------------------------------------------------------------------------------- |
| Approved                     | Execute the skill, continue the loop.                                             |
| Rejected                     | `tool_result` says it was rejected (`skill.error.rejected`); the model continues. |
| Expired                      | Open: run fails or is cancelled. Value of the expiry is open.                     |
| Replayed or already decided  | Refused. Proposed code `APPROVAL_ALREADY_DECIDED` (409).                          |
| Token or input hash mismatch | Refused. Proposed code `APPROVAL_INVALID` (422).                                  |
| Policy now forbids the call  | The run moves to `failed`.                                                        |

**Who approves (decision 3, open):** the end user (through the tenant's client) or a tenant operator. Recommendation: both, as an approver setting per skill, with the token bound to the end user. Until decided, the approver setting is part of the skill's approval policy.

**Idempotent effects:** anything that happened before the pause must be safe to repeat, because the loop re-enters on resume. The same rule holds when approvals are replayed.

## 10. Identity and variables

- The identity reaching the skill is always the platform-signed `end_user` (`tenancy-and-auth.md` section 5).
- `state_updates` from a skill result are written to **conversation-scope** variables.
- A skill version may declare a mapping from output fields to named variables, so the tenant does not need custom code to store them. (default; format open)
- `messages` in a result are optional text for the user, delivered as assistant parts.

## 11. Async skills (F6)

For slow operations. (default pattern; details proposal)

1. The skill answers `202` with a handle.
2. The run records the step as waiting. The worker ends the job and the run stays in `in_progress` with the step marked `waiting_callback`. (proposal)
3. The skill later posts a **signed callback** to the platform. Every inbound webhook verifies a signature. (decided, standard section 9) The callback secret is per skill and mode. (proposal)
4. The API verifies, stores the result and enqueues the resume.
5. The worker continues the loop.
6. A wait timeout bounds how long a run can wait. (open)

An alternative for the same need is to answer 200 with a "working on it" message and deliver the real outcome as a later message. (default, Dialogflow pattern)

## 12. Mock skills and test mode (F3)

- A mock is declarative: an input matcher mapped to a canned output, with latency and failure injection.
- Mocks are selected in `test` mode or by evals. They are unreachable with a live credential.
- Evals never call a tenant's real webhook.

## 13. MCP servers as skill sources (F7)

1. The tenant registers an MCP server URL (HTTPS, through the egress client).
2. **Connect:** OAuth 2.1 with PKCE (S256, and refuse to continue if the server does not advertise it), the `resource` parameter (RFC 8707), validation of `iss` (RFC 9207) before exchanging the code, a client metadata document hosted by us in preference to dynamic client registration (deprecated), bearer token only in the header, refresh-token rotation. **No token passthrough:** a client's token is never forwarded to other services.
3. **Step-up:** on `403 insufficient_scope` request the missing scope, with a bounded number of retries.
4. **Discover** with `tools/list`. Store a **hash** of the list.
5. Each tool becomes a skill named `mcpServerSlug__toolName` (sanitized). New or changed tools are **disabled until the tenant re-approves them**.
6. Tool annotations are untrusted. Approval policy is ours.
7. `structuredContent` maps to variables. `isError` becomes a `tool.error`.
8. A multi round-trip request (`input_required`) pauses the run in `requires_action`, like an approval.
9. Tokens are stored in a vault encrypted per tenant and per server (same envelope scheme).

Protocol decisions (ADR 0006): target spec **2026-07-28** (stateless, no `initialize`, no `Mcp-Session-Id`, required `Mcp-Method` and `Mcp-Name` headers), compatible with 2025-11-25 for the 12-month window, **Streamable HTTP only**. **Gate before F7:** confirm which `@modelcontextprotocol/sdk` version implements 2026-07-28 (npm showed 1.32.2; unconfirmed).

## 14. Errors in this area (API level)

| Code                       | HTTP | When                                                              |
| -------------------------- | ---- | ----------------------------------------------------------------- |
| `VALIDATION_FAILED`        | 422  | Bad skill body, schema outside the strict subset, name collision. |
| `APPROVAL_INVALID`         | 422  | Token or input hash mismatch (proposal).                          |
| `APPROVAL_ALREADY_DECIDED` | 409  | Replay or second decision (proposal).                             |
| `RESOURCE_NOT_FOUND`       | 404  | Unknown skill, run or approval, or outside the caller's scope.    |

## 15. Open items

| Item                                                                                                   | Status                          |
| ------------------------------------------------------------------------------------------------------ | ------------------------------- |
| Who approves, end user or operator (decision 3)                                                        | open                            |
| Approval expiry value and outcome                                                                      | open                            |
| Predicate language for approval policy                                                                 | open                            |
| Circuit-breaker thresholds                                                                             | open                            |
| Output-to-variable mapping format                                                                      | open                            |
| Where the signing secret lives (per skill and mode)                                                    | proposal                        |
| Request body fields                                                                                    | proposal                        |
| Async wait state and timeout                                                                           | proposal / open                 |
| Ed25519 signing (decision 6)                                                                           | open                            |
| MCP SDK version for spec 2026-07-28                                                                    | open (gate before F7)           |
| A vault for end-user OAuth tokens, for skills that act on the user's behalf with delegated credentials | open (F7, same envelope scheme) |
