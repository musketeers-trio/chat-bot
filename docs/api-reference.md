# API reference (company API)

The HTTP API a company's own systems call with its API key. For the path from sign-up to a first call see [company-onboarding.md](company-onboarding.md). Routes used only by the Musk console are in [frontend-integration.md](frontend-integration.md).

## Conventions

| Topic       | Rule                                                                                                         |
| ----------- | ------------------------------------------------------------------------------------------------------------ |
| Base URL    | `https://<host>/api/v1`. Every route is under `/api/v1`.                                                     |
| Auth        | `Authorization: Bearer mk_live_...` on every route except `GET /health`.                                     |
| Format      | JSON in and out, `Content-Type: application/json`. `snake_case` fields. Dates ISO-8601 UTC.                  |
| Request id  | Send `X-Request-Id` (8 to 64 chars of `A-Za-z0-9._-`) or one is generated. Echoed in the header and `meta`.  |
| Ids         | UUIDs. An id that is not a UUID answers `404`.                                                               |
| Scope       | A key only reaches its own company's data. Anything else, including another company's ids, answers `404`.    |
| Rate limits | None yet (except sign-in). Do not rely on the absence: back off on `429` when it arrives.                    |
| Idempotency | No `Idempotency-Key` yet. A retried `POST .../messages` creates a second run: do not retry it automatically. |

A key works while it is not revoked and the company is `approved`; otherwise every route answers `401`.

### Envelope

Success: `{ "data": ..., "meta": { "request_id": "..." } }`.
Error: `{ "error": { "code", "message", "details" }, "meta": { "request_id": "..." } }`. `code` is stable, `message` is for people and may change. Unknown routes use the same shape.

| HTTP | `code`                | When                                                                                 |
| ---- | --------------------- | ------------------------------------------------------------------------------------ |
| 401  | `UNAUTHENTICATED`     | Missing, malformed, revoked or wrong key (all answer the same).                      |
| 404  | `RESOURCE_NOT_FOUND`  | Unknown route or resource, or outside your company.                                  |
| 409  | `CONFLICT`            | The name is already taken (skills).                                                  |
| 422  | `VALIDATION_FAILED`   | Bad body. `details.fields` lists the failing fields; `details.problems` may explain. |
| 429  | `RATE_LIMIT_EXCEEDED` | Reserved.                                                                            |
| 500  | `INTERNAL_ERROR`      | Our fault. Retry later and quote `meta.request_id`.                                  |

Failures of the model do not come as HTTP errors: the run ends `failed` and carries the error (see Runs).

## Health

`GET /health` (no auth) answers `200 { "data": { "status": "ok" } }`.

## Conversations

A conversation is the memory of one chat: the assistant sees all of it. Keep the `id` you receive. There is no list route for a company key.

| Route                        | Body        | Answer                                                               |
| ---------------------------- | ----------- | -------------------------------------------------------------------- |
| `POST /conversations`        | none        | `201 { id, status, created_at }`                                     |
| `PATCH /conversations/{id}`  | `{ title }` | `{ id, title }`. 1 to 120 characters.                                |
| `DELETE /conversations/{id}` | none        | `{ id, deleted: true }`. Permanent: messages, runs and steps go too. |

## Messages

### `POST /conversations/{id}/messages`

Body `{ "text": "..." }`, 1 to 8000 characters, not blank. The model is never called inside this request: it queues a **run**. Answer `202`:

```json
{
  "data": {
    "run": { "id": "<uuid>", "status": "queued", "conversation_id": "<uuid>" },
    "message": { "id": "<uuid>" }
  }
}
```

### `GET /conversations/{id}/messages`

The history, oldest first, only `user` and `assistant` messages: `[{ id, role, parts, run_id, created_at }]`. `parts` is a list of typed parts; today only `{ "type": "text", "text": "..." }`. Ignore part types you do not know.

## Runs

A run is one execution of the assistant for one message.

```
queued -> in_progress -> completed | failed | cancelled
```

`requires_action` exists in the contract (approval of a skill) and is not produced yet. Treat it as "not finished".

| Route                    | Answer                                                                                                                                   |
| ------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /runs/{id}`         | `{ id, status, conversation_id, cancel_requested, error, created_at, started_at, finished_at }`                                          |
| `POST /runs/{id}/cancel` | The run. Safe to call twice. A queued run is cancelled at once; a running one stops at its next safe point and keeps its partial answer. |
| `GET /runs/{id}/events`  | Server-sent events (below).                                                                                                              |

Closing the event stream never cancels a run. Only `cancel` does.

A failed run has `error: { code, message, details? }`:

| `error.code`               | Meaning                                                                          |
| -------------------------- | -------------------------------------------------------------------------------- |
| `LLM_NOT_CONFIGURED`       | No usable provider connected for your company. The platform's key is never used. |
| `LLM_KEY_INVALID`          | The provider rejected your key.                                                  |
| `LLM_QUOTA_EXCEEDED`       | Your provider's quota or rate limit.                                             |
| `LLM_PROVIDER_UNAVAILABLE` | The provider is down or unreachable.                                             |
| `RUN_LIMIT_EXCEEDED`       | `details.limit` is `max_steps` (10), `timeout` or `token_budget`.                |
| `INTERNAL_ERROR`           | Our fault.                                                                       |

### Events

`GET /runs/{id}/events` is `text/event-stream`. It replays every event from the start, follows live events and ends after `done`.

- Resume with `Last-Event-ID: <n>` (or `?last_event_id=<n>`): only greater ids are sent. Ids are sequential per run.
- `204`: the run finished and its events were discarded (kept about 24 hours). Read `GET /runs/{id}` and the messages instead.
- `: ping` comments every ~15 s; `retry: 3000`.
- The browser `EventSource` cannot send `Authorization`: use `fetch` and read the stream (see [frontend-integration.md](frontend-integration.md) for a reader).

Every `data` is JSON with `type` equal to the event name:

| `event`                                          | Extra fields                                                                    |
| ------------------------------------------------ | ------------------------------------------------------------------------------- |
| `run.created`                                    | `bot_version_id`                                                                |
| `run.step.started`                               | `step_index`                                                                    |
| `message.delta`                                  | `step_index`, `text` (append it to the assistant's message)                     |
| `tool_call.delta`                                | `step_index`, `call_id`, `arguments_fragment`                                   |
| `tool_call.ready`                                | `step_index`, `call_id`, `skill`, `arguments`                                   |
| `tool.result`                                    | `step_index`, `call_id`, `summary` (cut to 500 characters)                      |
| `tool.error`                                     | `step_index`, `call_id`, `error: { code, message, details? }`                   |
| `run.step.completed`                             | `step_index`, `usage`                                                           |
| `usage`                                          | `usage: { input_tokens, output_tokens, cached_input_tokens, reasoning_tokens }` |
| `error`                                          | `error: { code, message, fault, details? }`                                     |
| `run.completed` / `run.failed` / `run.cancelled` | `status`                                                                        |
| `done`                                           | `status`. Last event: close the stream.                                         |

Also reserved: `run.requires_action`. Always ignore event names you do not know.

## AI provider (BYOK)

Your company uses its own model-provider key. Connect it from your systems with your API key; the key is stored **encrypted** and is never returned: only the provider, the model and the last four characters come back.

| Route                       | Body                                   | Answer                                                                                            |
| --------------------------- | -------------------------------------- | ------------------------------------------------------------------------------------------------- |
| `GET /models`               | none                                   | The providers and their models. `?provider=google` returns only that provider (`422` if unknown). |
| `GET /company/byok`         | none                                   | `{ provider, model, last4, updated_at }`, or `null` when nothing is connected.                    |
| `PUT /company/byok`         | `{ provider, model, secret }`          | The company, whose `byok` is the summary above. Replaces any key already connected.               |
| `POST /company/byok/test`   | none, or `{ provider, model, secret }` | A test report (below).                                                                            |
| `POST /company/byok/models` | `{ provider, secret? }`                | Which of the provider's models this key can really use (below).                                   |
| `DELETE /company/byok`      | none                                   | The company with `byok: null`. The stored key is deleted.                                         |

`GET /models` reads the catalog from the platform's database, so a provider or model can be added without a deploy. Each entry is a provider with its own models, in display order. To fill a model list after the person picks a provider, filter by it:

```json
{
  "data": [
    {
      "provider": "google",
      "label": "Google",
      "supported": true,
      "models": [
        { "id": "gemini-3.5-flash" },
        { "id": "gemini-3.8-flash" },
        { "id": "gemini-2.5-flash" },
        { "id": "gemini-3.1-pro-preview" }
      ]
    }
  ]
}
```

- `provider` is one of the values listed. `supported: true` means the provider can answer chats today (only Google); a key for another provider is saved, but a run that needs it fails with `LLM_NOT_CONFIGURED`.
- The model list is a guide, not a gate: any model id (1 to 80 characters) is accepted, because the provider decides which ids exist.
- `secret` is 8 to 400 characters. Errors: `422 VALIDATION_FAILED` with `details.fields` `provider`, `model` or `secret`; `422` if the company is not `approved`; `500` if the server has no `SECRETS_KEK`.

### Test the configuration

`POST /company/byok/test` makes one small real request to the provider with the key, to check that the key, the model and the provider answer together.

- **Without a body** it tests what you have connected.
- **With `{ provider, model, secret }`** it tests that key **without saving it**, so you can check a key before storing it with `PUT`.

It answers `200` with a report, whether the test passed or not (the answer is the point):

```json
{ "data": { "ok": true, "provider": "google", "model": "gemini-2.5-flash", "duration_ms": 1248 } }
{ "data": { "ok": false, "provider": "google", "model": "gemini-2.5-pro", "duration_ms": 391,
            "error": { "code": "LLM_NOT_CONFIGURED",
                       "message": "The provider does not offer the model \"gemini-2.5-pro\" to this key. Choose another model.",
                       "details": { "provider": "google", "provider_status": 404, "provider_code": "NOT_FOUND",
                                    "provider_message": "This model models/gemini-2.5-pro is no longer available to new users. ..." } } } }
```

`error.details` carries **what the provider itself answered**, so you can see the real reason: `provider`, `provider_status` (HTTP status), and when the provider sent them `provider_code` and `provider_message` (cut to 300 characters, with anything that looks like a key removed). The same `details` appear in the `error` of a failed run (`GET /runs/{id}` and the `error` event). Our own `message` is a fixed sentence; read `details` for the provider's words.

| `error.code`               | Meaning                                                                                                                                                                     |
| -------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `LLM_KEY_INVALID`          | The provider rejected the key.                                                                                                                                              |
| `LLM_QUOTA_EXCEEDED`       | The key's quota or rate limit was reached.                                                                                                                                  |
| `LLM_PROVIDER_UNAVAILABLE` | The provider could not be reached, or failed (5xx).                                                                                                                         |
| `LLM_NOT_CONFIGURED`       | The provider has no adapter yet (not called), **or** it answered 404: this key cannot use that model (retired, or closed to new accounts). Pick another from `GET /models`. |

### Which models can this key use?

A provider can **list** a model and still refuse it for your key (a retired model, or a project opened after the model was closed to new accounts). So neither the catalog from `GET /models` nor the provider's own list is a promise. To know what works before you save anything, ask:

`POST /company/byok/models` with `{ "provider": "google", "secret": "<your provider key>" }` (without `secret` it uses the key you saved, for the provider it was saved for). It does two things at once:

1. Every model of that provider **in our catalog** is tried with one small real request, a few at a time.
2. It asks the **provider itself** which models this key can see, and adds the ones that are not in our catalog.

You get one entry per model: ours first, in catalog order, then those only the provider listed.

```json
{
  "data": {
    "provider": "google",
    "models": [
      { "id": "gemini-3.5-flash", "available": true, "source": "catalog" },
      {
        "id": "gemini-2.5-pro",
        "available": false,
        "source": "catalog",
        "error": {
          "code": "LLM_NOT_CONFIGURED",
          "message": "The provider does not offer the model \"gemini-2.5-pro\" to this key. Choose another model.",
          "details": {
            "provider": "google",
            "provider_status": 404,
            "provider_message": "This model ... is no longer available to new users. ..."
          }
        }
      },
      { "id": "gemini-4-neon", "available": null, "source": "provider" }
    ]
  }
}
```

| Field       | Meaning                                                                                                                                                        |
| ----------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `source`    | `catalog`: in our catalog and tried. `provider`: only the provider's own list has it.                                                                          |
| `available` | `true`: it answered. `false`: it was tried and failed (see `error`). `null`: the provider lists it for this key but it was **not tried** (not in our catalog). |

Offer your users the models with `"available": true` first; a model with `null` is a good candidate you can try with `POST /company/byok/test`. The key is not saved or echoed. Errors are as in the test above (`422` for an unknown provider, a missing or invalid key, or no stored key for that provider). It costs a few tiny requests on your provider quota. A model can fail for a passing reason (`LLM_QUOTA_EXCEEDED`, `LLM_PROVIDER_UNAVAILABLE`): read its `error.code` before ruling it out. If the provider's own list cannot be had, you still get the catalog models.

The catalog itself only grows: models are never removed from it, because older accounts still use them.

`422` means there is nothing to test: no provider connected and no body, an unknown provider, or a missing model or key (`details.fields` says which). The key is never echoed. The test uses a little of your provider quota, as one short message would.

- Treat the API key like a password: whoever holds it can replace your provider key.

## Skills

A skill is one capability of your own app that the assistant may call. These routes work with your API key and from the Musk console, and both see the same skills.

| Route                             | Body                                                                               | Answer                                                                           |
| --------------------------------- | ---------------------------------------------------------------------------------- | -------------------------------------------------------------------------------- |
| `GET /skills`                     | none                                                                               | `[ skill ]` ordered by `slug`                                                    |
| `POST /skills`                    | `slug`, `description`, `url`, `input_schema`, optional `timeout_ms`, `idempotent`  | `201 { skill, secret, advice }`. **`secret` is shown once.**                     |
| `PATCH /skills/{id}`              | any of `description`, `url`, `input_schema`, `timeout_ms`, `idempotent`, `enabled` | `{ skill, advice }`                                                              |
| `DELETE /skills/{id}`             | none                                                                               | `{ id, deleted: true }`                                                          |
| `POST /skills/{id}/rotate-secret` | none                                                                               | `{ skill, secret }`. The old secret stops working at once.                       |
| `POST /skills/{id}/test`          | `{ arguments }`                                                                    | `{ ok, status, duration_ms, message }`. Sends a signed call with `mode: "test"`. |

Creating, changing, rotating and testing need the company to be `approved` (`422` otherwise).

### The skill object

| Field                      | Type    | Meaning                                                                                                     |
| -------------------------- | ------- | ----------------------------------------------------------------------------------------------------------- |
| `id`                       | uuid    |                                                                                                             |
| `slug`                     | string  | `^[a-z][a-z0-9_]{1,63}$`, no `__`. Unique per company, immutable. It is the tool name the model sees.       |
| `description`              | string  | 10 to 2000 characters. The model reads it to decide when to call the skill. `advice` suggests improvements. |
| `url`                      | string  | `https` only, at most 2048 characters, no user or password, a public address. Checked again on every call.  |
| `input_schema`             | object  | The arguments, in the strict subset below (at most 16 KiB).                                                 |
| `timeout_ms`               | integer | 1000 to 30000. Default 5000.                                                                                |
| `idempotent`               | boolean | `true` allows one retry after a timeout, a connection failure or a 5xx. Default `false`.                    |
| `enabled`                  | boolean | A disabled skill is never offered to the model.                                                             |
| `version`                  | integer | Goes up when description, url, schema, timeout or `idempotent` change. Not when only `enabled` changes.     |
| `created_at`, `updated_at` | string  | ISO-8601.                                                                                                   |

The signing secret is never part of the object, not even sealed. A company may have 50 skills.

### Input schema (strict subset)

```json
{
  "type": "object",
  "additionalProperties": false,
  "properties": {
    "direccion": { "type": "string", "description": "Where the vehicle is" },
    "notas": { "type": ["string", "null"] }
  },
  "required": ["direccion", "notas"]
}
```

- The top level is an object with `additionalProperties: false`, at most 30 properties, nesting up to 4 levels.
- **Every** property is listed in `required`. An optional one is written as `[type, "null"]` and the assistant sends `null` when it has no value.
- Types: `string`, `number`, `integer`, `boolean`, `object`, `array` (with `items`). Keywords allowed: `type`, `description`, `enum` (1 to 50 values), `items`, `properties`, `required`, `additionalProperties`. Anything else (`$ref`, `oneOf`, `pattern`, ...) is refused.
- Violations answer `422 VALIDATION_FAILED` with `details.fields: ["input_schema"]` and `details.problems`.

### Validation errors

`422 VALIDATION_FAILED`, `details.fields[0]` is one of `slug`, `description`, `url`, `input_schema`, `timeout_ms`, `arguments`, `idempotent`, `enabled`, `company`. A taken `slug` answers `409 CONFLICT`.

## What your server receives

For each call the assistant makes, an HTTPS `POST` to the skill's `url`.

Headers: `Content-Type: application/json`, `webhook-id`, `webhook-timestamp`, `webhook-signature`.

```json
{
  "call_id": "call-1",
  "skill": "crear_servicio",
  "version": 1,
  "arguments": { "direccion": "Calle 1 #2-3", "notas": null },
  "conversation_id": "<uuid>",
  "run_id": "<uuid>",
  "mode": "live"
}
```

| Field                       | Meaning                                                                                |
| --------------------------- | -------------------------------------------------------------------------------------- |
| `call_id`                   | The tool call id.                                                                      |
| `skill`, `version`          | Which skill and which version of it.                                                   |
| `arguments`                 | Already validated against `input_schema`. A call with invalid arguments is never sent. |
| `conversation_id`, `run_id` | Correlation. Absent in a console test.                                                 |
| `mode`                      | `live`, or `test` for a call made with `POST /skills/{id}/test`.                       |

There is no end-user identity in the body yet. Read the body tolerantly and ignore fields you do not know.

### Signature (Standard Webhooks)

- `webhook-signature` is `v1,<base64>`: HMAC-SHA256 over `"<webhook-id>.<webhook-timestamp>.<raw body>"`, keyed with the bytes of the base64 part of your `whsec_...` secret.
- `webhook-timestamp` is in seconds. Reject anything older (or newer) than 5 minutes.
- `webhook-id` is stable across retries of the same call: use it as your idempotency key.
- Verify against the **raw** body before parsing it, and compare in constant time.

```js
import { createHmac, timingSafeEqual } from "node:crypto";

export function verify(secret, headers, rawBody) {
  const id = headers["webhook-id"];
  const ts = headers["webhook-timestamp"];
  if (Math.abs(Date.now() / 1000 - Number(ts)) > 300) return false;
  const key = Buffer.from(secret.replace("whsec_", ""), "base64");
  const expected = createHmac("sha256", key).update(`${id}.${ts}.${rawBody}`).digest("base64");
  return headers["webhook-signature"].split(" ").some((s) => {
    const given = Buffer.from(s.split(",")[1] ?? "");
    return (
      given.length === Buffer.byteLength(expected) && timingSafeEqual(given, Buffer.from(expected))
    );
  });
}
```

### What to answer

| Your answer               | The assistant is told                                                                                  | Retried?                   |
| ------------------------- | ------------------------------------------------------------------------------------------------------ | -------------------------- |
| `2xx`, JSON body          | That JSON. Read up to 64 KiB; a longer answer is cut and delivered as `{ "truncated": true, "text" }`. | no                         |
| `2xx`, plain text         | The text.                                                                                              | no                         |
| `2xx`, empty              | `null`.                                                                                                | no                         |
| `4xx`                     | `skill.error.http`, `details: { reason: "client_error", status, body }` (start of your answer).        | never                      |
| `3xx`                     | `skill.error.http`, `reason: "redirect"`. Redirects are never followed.                                | never                      |
| `5xx`                     | `skill.error.http`, `reason: "server_error"`.                                                          | once, only if `idempotent` |
| No answer in `timeout_ms` | `skill.error.timeout`.                                                                                 | once, only if `idempotent` |
| Connection failed         | `skill.error.http`, `reason: "network"`.                                                               | once, only if `idempotent` |

Other errors the assistant can receive without any call being made: `skill.error.schema` (arguments do not fit the schema, `details.direction` is `input`), `skill.error.blocked` (the address is not allowed), `skill.error.unknown` (the skill was removed or disabled mid-run). A failing skill never fails the run: the assistant reads the error as data and decides what to say. The request body is limited to 64 KiB.

### Outbound traffic rules

Calls leave through one safe client: HTTPS only, the name is resolved on **every** call and every address (A and AAAA) must be public, the connection goes to the address that was checked, redirects are not followed. Private, loopback, link-local and cloud-metadata addresses are refused even if the URL was accepted at registration.

## Current limits

- A skill runs as soon as the assistant decides to call it. There is no human approval step yet.
- Any active key of the company can manage its skills (no per-key scopes).
- A rotated secret replaces the old one immediately.
- The assistant uses at most 10 steps per run.
- Company rules and limits saved in the console are not yet applied to answers.
- Only Google (Gemini) provider keys can answer today.
