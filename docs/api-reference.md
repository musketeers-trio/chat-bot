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

| HTTP | `code`                     | When                                                                                 |
| ---- | -------------------------- | ------------------------------------------------------------------------------------ |
| 401  | `UNAUTHENTICATED`          | Missing, malformed, revoked or wrong key (all answer the same).                      |
| 404  | `RESOURCE_NOT_FOUND`       | Unknown route or resource, or outside your company.                                  |
| 409  | `CONFLICT`                 | The name is already taken (skills).                                                  |
| 409  | `APPROVAL_ALREADY_DECIDED` | A confirmation was already decided (see Confirmation before something changes).      |
| 409  | `INVALID_STATE_TRANSITION` | You decided a call, but the run is not waiting any more (for example, cancelled).    |
| 422  | `APPROVAL_INVALID`         | The `input_hash` is not the one of the call that is waiting.                         |
| 422  | `VALIDATION_FAILED`        | Bad body. `details.fields` lists the failing fields; `details.problems` may explain. |
| 429  | `RATE_LIMIT_EXCEEDED`      | Reserved.                                                                            |
| 500  | `INTERNAL_ERROR`           | Our fault. Retry later and quote `meta.request_id`.                                  |

Failures of the model do not come as HTTP errors: the run ends `failed` and carries the error (see Runs).

## Health

`GET /health` (no auth) answers `200 { "data": { "status": "ok" } }`.

## Conversations

A conversation is the memory of one chat: the assistant sees all of it. Keep the `id` you receive. There is no list route for a company key.

| Route                        | Body                                                                                    | Answer                                                                                                  |
| ---------------------------- | --------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| `POST /conversations`        | none, or `{ end_user }` ([Acting as the person](#acting-as-the-person-who-is-chatting)) | `201 { id, status, title, created_at }`                                                                 |
| `PATCH /conversations/{id}`  | `{ title }`                                                                             | `{ id, title }`. 1 to 120 characters.                                                                   |
| `DELETE /conversations/{id}` | none                                                                                    | `{ id, deleted: true }`. Permanent: messages, runs, confirmations and the stored person's token go too. |

## Messages

### `POST /conversations/{id}/messages`

Body `{ "text": "..." }`, 1 to 8000 characters, not blank. An optional `end_user` replaces the stored person's token ([Acting as the person](#acting-as-the-person-who-is-chatting)). The model is never called inside this request: it queues a **run**. Answer `202`:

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
        in_progress <-> requires_action     (waiting for a person to confirm a call)
```

`requires_action` means **not finished, waiting**: a skill with `confirm` asked for a person's confirmation (see [Confirmation before something changes](#confirmation-before-something-changes)). A run takes at most 10 steps and 120 seconds of working time; the time spent waiting for a confirmation does not count.

| Route                                                   | Answer                                                                                                                                                                       |
| ------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /runs/{id}`                                        | `{ id, status, conversation_id, cancel_requested, error, created_at, started_at, finished_at }`                                                                              |
| `POST /runs/{id}/cancel`                                | The run. Safe to call twice. A queued run, or one waiting for a confirmation, is cancelled at once; a running one stops at its next safe point and keeps its partial answer. |
| `GET /runs/{id}/approvals`, `POST /runs/{id}/approvals` | The calls waiting for a confirmation, and the decision on one. See [Confirmation before something changes](#confirmation-before-something-changes).                          |
| `GET /runs/{id}/events`                                 | Server-sent events (below).                                                                                                                                                  |

Closing the event stream never cancels a run. Only `cancel` does.

A failed run has `error: { code, message, details? }`:

| `error.code`               | Meaning                                                                                   |
| -------------------------- | ----------------------------------------------------------------------------------------- |
| `LLM_NOT_CONFIGURED`       | No usable provider connected for your company. The platform's key is never used.          |
| `LLM_KEY_INVALID`          | The provider rejected your key.                                                           |
| `LLM_QUOTA_EXCEEDED`       | Your provider's quota or rate limit.                                                      |
| `LLM_PROVIDER_UNAVAILABLE` | The provider is down or unreachable.                                                      |
| `RUN_LIMIT_EXCEEDED`       | `details.limit` is `max_steps` (10), `timeout` (120 s of working time) or `token_budget`. |
| `INTERNAL_ERROR`           | Our fault.                                                                                |

### Events

`GET /runs/{id}/events` is `text/event-stream`. It replays every event from the start, follows live events and ends after `done`.

- Resume with `Last-Event-ID: <n>` (or `?last_event_id=<n>`): only greater ids are sent. Ids are sequential per run.
- `204`: the run finished and its events were discarded (kept about 24 hours). Read `GET /runs/{id}` and the messages instead.
- `: ping` comments every ~15 s; `retry: 3000`.
- The browser `EventSource` cannot send `Authorization`: use `fetch` and read the stream (see [frontend-integration.md](frontend-integration.md) for a reader).

Every `data` is JSON with `type` equal to the event name:

| `event`                                          | Extra fields                                                                                |
| ------------------------------------------------ | ------------------------------------------------------------------------------------------- |
| `run.created`                                    | `bot_version_id`                                                                            |
| `run.step.started`                               | `step_index`                                                                                |
| `message.delta`                                  | `step_index`, `text` (append it to the assistant's message)                                 |
| `tool_call.delta`                                | `step_index`, `call_id`, `arguments_fragment`                                               |
| `tool_call.ready`                                | `step_index`, `call_id`, `skill`, `arguments`                                               |
| `tool.result`                                    | `step_index`, `call_id`, `summary` (cut to 500 characters)                                  |
| `tool.error`                                     | `step_index`, `call_id`, `error: { code, message, details? }`                               |
| `run.requires_action`                            | `step_index`, `call_id`, `skill`, `arguments`, `input_hash` (**ask the person to confirm**) |
| `run.step.completed`                             | `step_index`, `usage`                                                                       |
| `usage`                                          | `usage: { input_tokens, output_tokens, cached_input_tokens, reasoning_tokens }`             |
| `error`                                          | `error: { code, message, fault, details? }`                                                 |
| `run.completed` / `run.failed` / `run.cancelled` | `status`                                                                                    |
| `done`                                           | `status`. Last event: close the stream.                                                     |

While a run waits for a confirmation the stream stays open and continues after the decision. Always ignore event names you do not know. `arguments` keep the casing your skill declared.

## Acting as the person who is chatting

If your own API already knows who is calling (a token for each person), the assistant can call it **as that person**: your API applies that person's permissions, with nothing new to write on your side. It works with an **http skill** that has `"auth": "user_token"` (see [Skills](#skills)).

Hand over the person's token when you open the conversation, or with any message:

```bash
curl -X POST $API/conversations -H "Authorization: Bearer $KEY" -H "Content-Type: application/json" \
  -d '{"end_user":{"token":"1|abc...","expires_at":"2026-12-12T18:00:00Z"}}'

curl -X POST $API/conversations/<conversation_id>/messages -H "Authorization: Bearer $KEY" -H "Content-Type: application/json" \
  -d '{"text":"I need a plumber","end_user":{"token":"2|def..."}}'
```

| Field                 | Rule                                                                                                                                                                                                                                                                                                      |
| --------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `end_user.id`         | Optional, read when you open the conversation. Your own id for the person: 1 to 128 characters, or a whole number (kept as text). Kept with the conversation so you can read that person's [activity](#activity-log). A label, not a credential: it may come without a token. On a message it is ignored. |
| `end_user.token`      | 8 to 4096 visible characters, no spaces (a Sanctum, JWT or similar token). Required whenever `end_user` has no `id`, and on every message that carries `end_user`.                                                                                                                                        |
| `end_user.expires_at` | Optional. A date and time **with a zone**, in the future. The platform keeps the token until then, and **never longer than 24 hours** after it received it.                                                                                                                                               |
| Renewing              | A new `end_user` on any message **replaces** the stored one. Send it whenever the person's token is renewed, so a long conversation never runs on an expired token.                                                                                                                                       |
| Errors                | `422 VALIDATION_FAILED` with `details.fields` `end_user`, `end_user.id`, `end_user.token` or `end_user.expires_at`. Nothing is stored and no run is created.                                                                                                                                              |

- The token is stored **encrypted**, tied to that conversation, and deleted with the conversation. It never appears in any answer, event or log.
- It goes **only** to the HTTPS addresses of your own `user_token` skills. Never to a webhook skill, and never through a redirect.
- With no token, an expired one, or when your API answers `401`, the assistant gets `skill.error.auth_required`, asks the person to sign in again, and the call is not made.

Use a **short-lived token with limited abilities**, not an administrator's token.

## Confirmation before something changes

A skill with `confirm: true` does not run by itself: the run **stops** and waits for a person to confirm that exact call. It is **on by default for every write**, and cannot be turned off for a write that acts with the person's token. A read (`GET`) does not ask by default.

1. The assistant decides to call a skill with some arguments.
2. The run becomes `requires_action` and the stream sends `run.requires_action` with `call_id`, `skill`, the exact `arguments` and an `input_hash`. **Nothing has been sent to your API.**
3. Your app shows the person what is about to happen and sends their answer.
4. Approved: the call is made and the run continues. Rejected: the assistant is told the person did not confirm (`skill.error.rejected`) and answers accordingly.

`GET /runs/{id}/approvals` lists what is waiting (for example after a page reload): `[ { call_id, skill, status, input_hash, arguments, created_at } ]`, with `status` `pending`, `approved` or `rejected`. Decide with:

```bash
curl -X POST $API/runs/<run_id>/approvals -H "Authorization: Bearer $KEY" -H "Content-Type: application/json" \
  -d '{"call_id":"call-1","decision":"approve","input_hash":"<input_hash>"}'
```

`decision` is `"approve"` or `"reject"`; all three fields are required (`422` names the missing one). It answers `200 { run, approval }` with the run back in `in_progress` and `approval: { call_id, skill, status, input_hash, decided_at, decided_by }`.

- **Send back the `input_hash` you were given.** It ties the decision to those exact arguments; another value is `422 APPROVAL_INVALID` and decides nothing.
- A call is decided **once**. A second answer, even the opposite one, is `409 APPROVAL_ALREADY_DECIDED`.
- Keep the **same stream open**: the run continues on it after the decision.
- `decided_by` records who: `company:<id>` for your key (or `user:<id>` for a person on your team in the console).
- A waiting run waits until it is decided or cancelled. There is no expiry yet. Several confirmations in one run come one after another.

Show the person the arguments in plain words, not as JSON, and make rejecting as easy as approving.

## Activity log

What happens to each person who talks to your bot: what they wrote, whether a run ended well, whether a skill failed to answer, whether their connection dropped. Use it to answer "what happened to this person?" and, from your own backend, to show a person their own history.

`GET /activity` with your key. It only ever returns your own company's events: another company's `company_id` answers `404`. Newest first.

| Query              | Meaning                                                                                                        |
| ------------------ | -------------------------------------------------------------------------------------------------------------- |
| `end_user_id`      | Only that person's events: the `end_user.id` you sent when you opened their conversation. 1 to 128 characters. |
| `conversation_id`  | Only one conversation (a UUID).                                                                                |
| `kind`             | One or more kinds, comma-separated (see below).                                                                |
| `severity`         | `info`, `warn` or `error`, comma-separated.                                                                    |
| `page`, `per_page` | Offset pagination. `per_page` defaults to 20 and is at most 100.                                               |

Answer: `{ "data": [ event ], "meta": { "request_id": "...", "pagination": { "page", "per_page", "total", "total_pages", "has_more" } } }`. A value that cannot be used answers `422 VALIDATION_FAILED` naming the field.

```json
{
  "id": "5c1e...",
  "at": "2026-12-11T14:02:11.000Z",
  "kind": "skill.failed",
  "severity": "warn",
  "tenant_id": "<your company id>",
  "conversation_id": "9a3f...",
  "run_id": "77b0...",
  "end_user_id": "45",
  "code": "skill.error.timeout",
  "detail": { "skill": "create_service" },
  "text": null
}
```

Absent values are `null`, never missing. Ignore fields and `kind` values you do not know.

| `kind`                | `severity` | Meaning                                                                                                                                                                                                      |
| --------------------- | ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `message.received`    | `info`     | A message from the person was accepted. `text` shows what they wrote.                                                                                                                                        |
| `run.completed`       | `info`     | The assistant answered.                                                                                                                                                                                      |
| `run.failed`          | `error`    | The run ended with an error. `code` is the stable code (for example `LLM_KEY_INVALID`, `LLM_PROVIDER_UNAVAILABLE`); `detail.fault` is `tenant` (you fix it) or `platform` (we do).                           |
| `run.cancelled`       | `info`     | The run was cancelled.                                                                                                                                                                                       |
| `run.requires_action` | `info`     | The run waits for a confirmation. `detail.skill` names the skill. The arguments are not logged.                                                                                                              |
| `skill.failed`        | `warn`     | A skill did not answer, or answered with an error. `code` is the `skill.error.*` code (for example `skill.error.timeout`). The run may still finish.                                                         |
| `stream.disconnected` | `warn`     | The person's event stream closed before the run ended, for example a dropped connection. It never cancels the run. `detail.last_event_id` is the last event delivered: reconnect with it as `Last-Event-ID`. |

**Showing a person their own events.** The key reads every person of your company, so:

- Call it from your **server**, never from a browser or a mobile app.
- Take `end_user_id` from your own session, never from something the person typed.
- Decide what to show: `code` and `detail` are for your team.

**About `text`.** It exists only on `message.received` and is read from the conversation when you ask: shortened to 200 characters, with anything that looks like a key replaced by `[REDACTED]`. It is `null` once the conversation is deleted (the event itself stays). The log never holds what your skills received or answered.

Events are written on a best-effort basis: a failure to write one never fails a message or a run.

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

## Apps

A company connects one or more of its own apps. Each app has its own keys (for example one for tests and one for production), its own skills and its own set-up. Apps never share skills. These routes work with your API key and from the Musk console.

| Route              | Body                                | Answer                                  |
| ------------------ | ----------------------------------- | --------------------------------------- |
| `GET /apps`        | none                                | `[ app ]`, newest first                 |
| `POST /apps`       | `name` (1 to 60 characters)         | `201 app`, with no set-up               |
| `GET /apps/{id}`   | none                                | `app`                                   |
| `PATCH /apps/{id}` | any of `name`, `config` (see below) | `app`. `config` is replaced as a whole. |

Creating and changing need the company to be `approved` (`422` otherwise). An app of another company is `404`. A company may have 20 apps.

To create a key or a skill inside an app, send its `app_id` to `POST /keys` or `POST /skills`. A key or a skill never moves to another app. `GET /skills?app_id={id}` lists one app's skills.

A conversation opened with a key of an app belongs to that app: the assistant offers only that app's skills (none if the app has `config.skills: false`), each with its `rule`, and answers with the provider the app chose. If the app chose a provider your company has not connected, the run fails with `LLM_NOT_CONFIGURED`. Keys of the other apps get `404` for that conversation. A key without an app keeps working with all the company's skills and provider.

### The app object

| Field                                          | Type            | Meaning                                                                                                                                                                           |
| ---------------------------------------------- | --------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `id`                                           | uuid            |                                                                                                                                                                                   |
| `name`                                         | string          | 1 to 60 characters.                                                                                                                                                               |
| `created_at`                                   | string          | ISO-8601.                                                                                                                                                                         |
| `config.ai`                                    | string or null  | The provider that answers for this app, with your own key (`openai`, `anthropic`, `google`). `null`: none.                                                                        |
| `config.know`, `config.rules`, `config.skills` | boolean or null | Whether the app uses each piece. `null`: not set.                                                                                                                                 |
| `config.rules_set`                             | object or null  | The app's own rules, same fields as the company's (`only_my_business`, `no_prices`, `handoff`, `hide_personal_data`, `extra` up to 1000 characters). `null`: the company's rules. |
| `config.sources`                               | array or null   | Ids of the knowledge sources the app uses (at most 100). `null`: all of them.                                                                                                     |
| `config.layout`                                | object or null  | Where the console placed the nodes of the canvas. At most 16 KiB. Not used by the assistant.                                                                                      |

A wrong value answers `422` naming the field, for example `config.ai`.

## Skills

A skill is one capability of your own app that the assistant may call. These routes work with your API key and from the Musk console, and both see the same skills.

There are **two kinds**:

|                       | **http skill** (`kind: "http"`)                                 | **webhook skill** (`kind: "webhook"`, the default)          |
| --------------------- | --------------------------------------------------------------- | ----------------------------------------------------------- |
| What it is            | A normal call to an API you already have                        | A signed `POST` to an address you build for the platform    |
| Code on your side     | None, if your API already does what you need                    | A small handler that checks the signature and answers       |
| Method                | `GET`, `POST`, `PUT`, `PATCH` or `DELETE`                       | Always `POST`                                               |
| Arguments go in       | The path (`{id}`), the query (`GET`, `DELETE`) or the JSON body | A JSON envelope that also carries ids and the skill version |
| Can act as the person | **Yes** (`auth: "user_token"`)                                  | No, never                                                   |

| Route                             | Body                                                                                                                                               | Answer                                                                                                 |
| --------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| `GET /skills`                     | none; optional query `app_id`                                                                                                                      | `[ skill ]` ordered by `slug`                                                                          |
| `POST /skills`                    | `slug`, `description`, `url`, `input_schema`; optional `kind`, `method`, `access`, `auth`, `confirm`, `timeout_ms`, `idempotent`, `app_id`, `rule` | `201 { skill, secret, advice }`. **`secret` is shown once.**                                           |
| `PATCH /skills/{id}`              | any of `description`, `url`, `method`, `access`, `auth`, `confirm`, `input_schema`, `timeout_ms`, `idempotent`, `enabled`, `rule`                  | `{ skill, advice }`                                                                                    |
| `DELETE /skills/{id}`             | none                                                                                                                                               | `{ id, deleted: true }`                                                                                |
| `POST /skills/{id}/rotate-secret` | none                                                                                                                                               | `{ skill, secret }`. The old secret stops working at once.                                             |
| `POST /skills/{id}/test`          | `{ arguments }`                                                                                                                                    | `{ ok, status, duration_ms, message }`. Sends **one real**, signed call (`mode: "test"` in a webhook). |

Creating, changing, rotating and testing need the company to be `approved` (`422` otherwise).

### The skill object

| Field                      | Type           | Meaning                                                                                                                                                 |
| -------------------------- | -------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `id`                       | uuid           |                                                                                                                                                         |
| `slug`                     | string         | `^[a-z][a-z0-9_]{1,63}$`, no `__`. Unique per company, immutable. It is the tool name the model sees.                                                   |
| `description`              | string         | 10 to 2000 characters. The model reads it to decide when to call the skill. `advice` suggests improvements.                                             |
| `url`                      | string         | `https` only, at most 2048 characters, no user or password, a public address. Checked again on every call. An http skill may have `{name}` in the path. |
| `kind`                     | string         | `webhook` (default) or `http`. Immutable.                                                                                                               |
| `method`                   | string         | `POST` for a webhook. For http: `GET`, `POST` (default), `PUT`, `PATCH`, `DELETE`.                                                                      |
| `access`                   | string         | `read` or `write`. Default `read` for `GET`, `write` otherwise. Say `read` for a search that uses `POST`.                                               |
| `auth`                     | string         | `none` (default) or `user_token` (http only): the call carries the person's token.                                                                      |
| `confirm`                  | boolean        | Ask the person before each call. Default **on for a `write`**, off for a `read`. Cannot be off for a write with `user_token`.                           |
| `input_schema`             | object         | The arguments, in the strict subset below (at most 16 KiB).                                                                                             |
| `timeout_ms`               | integer        | 1000 to 30000. Default 5000.                                                                                                                            |
| `idempotent`               | boolean        | `true` allows one retry after a timeout, a connection failure or a 5xx. Default `false`.                                                                |
| `enabled`                  | boolean        | A disabled skill is never offered to the model.                                                                                                         |
| `app_id`                   | uuid or null   | The app the skill belongs to. Set on creation, never changes. `null` for a skill made before apps existed.                                              |
| `rule`                     | string or null | The skill's own rule, in your words (up to 1000 characters). An empty string removes it.                                                                |
| `version`                  | integer        | Goes up when description, url, method, access, `auth`, `confirm`, schema, timeout, `idempotent` or `rule` change. Not when only `enabled` changes.      |
| `created_at`, `updated_at` | string         | ISO-8601.                                                                                                                                               |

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

> A webhook skill's `access` defaults to `write`, so it **asks for confirmation by default**. Register it with `"confirm": false` if it should run without asking.

### Validation errors

`422 VALIDATION_FAILED`, `details.fields[0]` is one of `slug`, `description`, `url`, `kind`, `method`, `access`, `auth`, `confirm`, `input_schema`, `timeout_ms`, `arguments`, `idempotent`, `enabled`, `company`. A taken `slug` answers `409 CONFLICT`. Rules that tie the pieces together: a webhook is always `POST` and its URL has no `{placeholders}`; `user_token` is only for an http skill; a `{name}` in an http URL must be a **required, non-null** argument of the schema; `GET` and `DELETE` send the other arguments as a query, so their schema may only hold plain values and lists of them; a write with `user_token` cannot have `confirm: false`.

## What your server receives

For each call the assistant makes, an HTTPS request to the skill's `url`.

### From an http skill

The platform builds a normal REST call from the arguments the assistant gave:

| Part                                          | Where it goes                                                                                 |
| --------------------------------------------- | --------------------------------------------------------------------------------------------- |
| `{name}` in the `url`                         | The argument of that name, URL-encoded. An empty value, `.` or `..` is refused.               |
| The other arguments of a `GET` or `DELETE`    | The **query**. Lists repeat (`tags=a&tags=b`), `null` is left out.                            |
| The other arguments of `POST`, `PUT`, `PATCH` | The **JSON body**. Optional arguments left empty arrive as `null`: read `null` as "not sent". |

For example, `url` `https://api.yourcompany.com/v1/properties/{property_id}/services`, method `POST`, with `property_id: "p-7"` and `description: "Roof leak"` becomes `POST /v1/properties/p-7/services` with the body `{"description":"Roof leak"}`. The assistant **chains** skills by itself (it looks a property up, reads the id, then creates the service): register both.

Headers: `Content-Type` and `Accept: application/json`; `Authorization: Bearer <token>` only with `auth: "user_token"`; `Idempotency-Key` on every `POST` (the same value on a retry, so a retry does not create twice); and the signature headers below (optional to check on an http skill).

### From a webhook skill

An HTTPS `POST`.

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

The webhook never carries the person's identity or token: for that use an http skill with `auth: "user_token"`. Read the body tolerantly and ignore fields you do not know.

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

| Your answer                                | The assistant is told                                                                                  | Retried?                   |
| ------------------------------------------ | ------------------------------------------------------------------------------------------------------ | -------------------------- |
| `2xx`, JSON body                           | That JSON. Read up to 64 KiB; a longer answer is cut and delivered as `{ "truncated": true, "text" }`. | no                         |
| `2xx`, plain text                          | The text.                                                                                              | no                         |
| `2xx`, empty                               | `null`.                                                                                                | no                         |
| `401` (http skill with the person's token) | `skill.error.auth_required`: the assistant asks the person to sign in again.                           | never                      |
| `403`                                      | `skill.error.forbidden`: the assistant tells the person they have no access.                           | never                      |
| `404`, `409`, `422`                        | `skill.error.precondition`: something the call needs is missing or in conflict.                        | never                      |
| other `4xx`                                | `skill.error.http`, `details: { reason: "client_error", status, body }` (start of your answer).        | never                      |
| `3xx`                                      | `skill.error.http`, `reason: "redirect"`. Redirects are never followed.                                | never                      |
| `5xx`                                      | `skill.error.http`, `reason: "server_error"`.                                                          | once, only if `idempotent` |
| No answer in `timeout_ms`                  | `skill.error.timeout`.                                                                                 | once, only if `idempotent` |
| Connection failed                          | `skill.error.http`, `reason: "network"`.                                                               | once, only if `idempotent` |

`skill.error.forbidden` and `skill.error.precondition` carry `details: { reason, status, body }` with the start of your answer, so write a clear message there: the assistant reads it to tell the person what is missing. On a `precondition` it creates the missing record only with another skill you registered; if you have none, it tells the person instead of guessing. The platform also adds a fixed rule to every bot's prompt that tells the assistant to say so when a step is not covered by its skills or is not allowed, whatever the bot's own prompt says.

Other errors the assistant can receive without any call being made: `skill.error.schema` (arguments do not fit the schema, `details.direction` is `input`), `skill.error.blocked` (the address is not allowed), `skill.error.unknown` and `skill.error.not_allowed` (the assistant asked for a skill that does not exist, was removed or is disabled: it is told in a fixed message that the action is not available), `skill.error.auth_required` (the person's token is missing or expired, see Acting as the person), `skill.error.approval_required` (a safety net: a skill that needs confirmation did not get one) and `skill.error.rejected` (the person did not confirm). A failing skill never fails the run: the assistant reads the error as data and decides what to say. The request body is limited to 64 KiB.

### Outbound traffic rules

Calls leave through one safe client: HTTPS only, the name is resolved on **every** call and every address (A and AAAA) must be public, the connection goes to the address that was checked, redirects are not followed. Private, loopback, link-local and cloud-metadata addresses are refused even if the URL was accepted at registration.

## Example: create a service as the person

Two http skills let the assistant find a property by its code and then create a service for it, **as the person who is chatting**, after they confirm.

```json
{
  "slug": "find_property",
  "description": "Finds a property by its code and returns its id. Use it before creating a service, when the person gives a code such as ABC-123. Do not use it to create anything.",
  "url": "https://api.yourcompany.com/v1/properties/search",
  "kind": "http",
  "method": "GET",
  "auth": "user_token",
  "input_schema": {
    "type": "object",
    "additionalProperties": false,
    "properties": { "code": { "type": "string" } },
    "required": ["code"]
  }
}
```

```json
{
  "slug": "create_service",
  "description": "Creates a service for a property. Use it when the person asks for a service and you already know the property id (use find_property first) and what they need. Do not use it to change an existing service.",
  "url": "https://api.yourcompany.com/v1/properties/{property_id}/services",
  "kind": "http",
  "method": "POST",
  "auth": "user_token",
  "input_schema": {
    "type": "object",
    "additionalProperties": false,
    "properties": { "property_id": { "type": "string" }, "description": { "type": "string" } },
    "required": ["property_id", "description"]
  }
}
```

Then your server:

1. `POST /conversations` with `{"end_user":{"token":"<the person's token>"}}`.
2. `POST /conversations/{id}/messages` with the person's text, and follow `/runs/{id}/events`.
3. On `run.requires_action`, show the person "Create a service for property p-7: Roof leak?" and send their answer to `POST /runs/{id}/approvals` with the `input_hash`.
4. Your API receives `POST /v1/properties/p-7/services` with `Authorization: Bearer <the person's token>`, and the assistant tells the person the result.

## Current limits

- A confirmation has no expiry, and you cannot choose per skill who may confirm: a waiting run waits until it is decided or cancelled.
- There is no fixed credential for a skill (an API key header, a renewing token): only the person's token. A skill that needs another credential must be a webhook.
- Skills cannot be imported from an OpenAPI file; register each one.
- The person's token is kept at most 24 hours and sent only to `user_token` http skills.
- Any active key of the company can manage its skills (no per-key scopes).
- A rotated secret replaces the old one immediately.
- The **test** call is a real call: it never carries a person's token (a `user_token` skill usually answers `401`), it is not retried and it does not ask for confirmation.
- The assistant uses at most 10 steps per run.
- Company rules and limits saved in the console are not yet applied to answers.
- Only Google (Gemini) provider keys can answer today.
- The activity log has no retention policy yet: events are kept until one exists. It does not record failed sign-ins (no company is known) and cannot be read by the person themself: your backend reads it for them.
