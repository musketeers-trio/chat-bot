# Company API

How a company connects its own app or server to the assistant, and everything it can do through the API. For the sign-up, approval and console steps that come before (getting an approved company and an API key), see [company-onboarding.md](company-onboarding.md).

Anything that does not work yet is marked **Not available yet** (section 10).

## 1. Connect

| Topic      | Rule                                                                                                                                                                |
| ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Base URL   | `https://<api>/api/v1` (the Musk team gives you `<api>`)                                                                                                            |
| Auth       | `Authorization: Bearer mk_live_...` on every route except `GET /health`                                                                                             |
| Format     | JSON in and out, `Content-Type: application/json`                                                                                                                   |
| Casing     | `snake_case` in every JSON field and event                                                                                                                          |
| Dates      | ISO-8601, for example `2026-12-10T15:26:18.000Z`                                                                                                                    |
| Request id | Send `X-Request-Id` (8 to 64 characters `A-Za-z0-9._-`) or let the server make one. It comes back in the header and in `meta.request_id`. Quote it in a bug report. |
| Where      | Call the API **from your server**. A key inside a web page or a mobile app is public. Browsers are not allowed by CORS unless the Musk team adds your origin.       |

The key stops working at once if you revoke it or if your company is suspended or not yet approved (`401`). Create one key per environment so you can revoke one without touching the other.

**Your data is yours.** A key only reaches the conversations opened with your company's keys. Another company's id answers `404`.

### Envelope

Success:

```json
{ "data": {}, "meta": { "request_id": "7424fd3c-4c80-480a-9b6b-3fd9d29b2dc2" } }
```

Error (the same shape on every route, including unknown ones):

```json
{
  "error": { "code": "VALIDATION_FAILED", "message": "…", "details": { "fields": ["text"] } },
  "meta": { "request_id": "…" }
}
```

`code` is stable and safe to branch on. `message` is for people and may change.

| HTTP | `code`                     | When                                                                                    |
| ---- | -------------------------- | --------------------------------------------------------------------------------------- |
| 401  | `UNAUTHENTICATED`          | The key is missing, wrong, revoked, or the company is not active. All answer the same.  |
| 404  | `RESOURCE_NOT_FOUND`       | Unknown route, or a conversation, run or call that does not exist **for your company**. |
| 409  | `APPROVAL_ALREADY_DECIDED` | A confirmation was already decided (section 6).                                         |
| 409  | `INVALID_STATE_TRANSITION` | You decided a call, but the run is not waiting any more (for example it was cancelled). |
| 422  | `VALIDATION_FAILED`        | A bad body. `details.fields` names the failing fields.                                  |
| 422  | `APPROVAL_INVALID`         | The `input_hash` is not the one of the call that is waiting (section 6).                |
| 500  | `INTERNAL_ERROR`           | Our fault. Retry later and quote the `request_id`.                                      |

A failure of the model or of a skill is **not** an HTTP error: the call succeeds and the run ends `failed` (section 3).

## 2. Quick start

```bash
export API=https://<api>/api/v1
export KEY=mk_live_...           # kept on your server

# 1. Open a conversation. Keep the id: the assistant remembers the conversation by it.
curl -X POST $API/conversations -H "Authorization: Bearer $KEY"
#    -> 201 { "data": { "id": "<conversation_id>", ... } }

# 2. Send a message. The answer is produced in the background, so this returns at once.
curl -X POST $API/conversations/<conversation_id>/messages \
  -H "Authorization: Bearer $KEY" -H "Content-Type: application/json" \
  -d '{"text":"Hola, ¿qué puedes hacer?"}'
#    -> 202 { "data": { "run": { "id": "<run_id>", "status": "queued" }, ... } }

# 3a. Read the answer as it is written (server-sent events).
curl -N $API/runs/<run_id>/events -H "Authorization: Bearer $KEY"

# 3b. Or poll until the run is "completed" or "failed", then read the messages.
curl $API/runs/<run_id> -H "Authorization: Bearer $KEY"
curl $API/conversations/<conversation_id>/messages -H "Authorization: Bearer $KEY"
```

The model is **never** called inside a request. Sending a message creates a **run** that a worker executes; you follow the run.

## 3. Routes

### `GET /health` (no key)

`200` `{ "data": { "status": "ok" } }`

### `POST /conversations`

Opens a conversation. The body is optional: `{ "end_user": { ... } }` hands over the person's token (section 5). `201`:

```json
{ "data": { "id": "<uuid>", "status": "bot", "title": null, "created_at": "…" } }
```

### `POST /conversations/{id}/messages`

Sends a user message. Body `{ "text": "…" }`, 1 to 8000 characters, not blank. An optional `end_user` replaces the stored person's token (section 5). `202`:

```json
{
  "data": {
    "run": { "id": "<uuid>", "status": "queued", "conversation_id": "<uuid>" },
    "message": { "id": "<uuid>" }
  }
}
```

Do not retry this call automatically: there is no `Idempotency-Key` yet, so a retry creates a second run.

### `GET /conversations/{id}/messages`

The history, oldest first, as a chat shows it (`user` and `assistant` messages; tool calls are not listed):

```json
{
  "data": [
    {
      "id": "<uuid>",
      "role": "assistant",
      "parts": [{ "type": "text", "text": "Hello!" }],
      "run_id": "<uuid>",
      "created_at": "…"
    }
  ]
}
```

`parts` is a list of typed parts. Today only `text` exists; skip part types you do not know.

### `PATCH /conversations/{id}`

Body `{ "title": "…" }` (1 to 120 characters). Returns `{ "id", "title" }`.

### `DELETE /conversations/{id}`

Deletes the conversation for good with its messages, runs, confirmations and the stored person's token. Returns `{ "id", "deleted": true }`. A run still in progress for it ends in an error.

There is no route to list conversations for a key: keep the ids you create.

### `GET /runs/{id}`

```json
{
  "data": {
    "id": "<uuid>",
    "status": "completed",
    "conversation_id": "<uuid>",
    "cancel_requested": false,
    "error": null,
    "created_at": "…",
    "started_at": "…",
    "finished_at": "…"
  }
}
```

### `POST /runs/{id}/cancel`

Stops a run and returns it. Safe to call twice. A queued run, or one **waiting for a confirmation**, becomes `cancelled` at once; a running one stops at its next safe point and the partial answer is kept. **Closing the event stream never cancels a run**: only this call does.

### `GET /runs/{id}/events`

The live stream, described in section 4.

### `GET /runs/{id}/approvals` and `POST /runs/{id}/approvals`

Confirmations, described in section 6.

### The life of a run

```text
queued -> in_progress -> completed
                      -> failed        (error is set)
                      -> cancelled
         in_progress <-> requires_action     (waiting for a person to confirm a call)
```

- A run takes at most **10 steps** (a step is one model answer plus the skills it called) and **120 seconds** of working time. The time spent **waiting for a confirmation does not count**.
- A failed run has `error: { code, message, details? }`:

| `error.code`               | Meaning                                                  | What to do                          |
| -------------------------- | -------------------------------------------------------- | ----------------------------------- |
| `LLM_NOT_CONFIGURED`       | No usable provider connected, or it is not supported yet | Connect a Google key in the console |
| `LLM_KEY_INVALID`          | Your provider rejected your key                          | Replace the key in the console      |
| `LLM_QUOTA_EXCEEDED`       | Your provider says you ran out of quota                  | Check your plan with the provider   |
| `LLM_PROVIDER_UNAVAILABLE` | The provider could not be reached                        | Retry later                         |
| `RUN_LIMIT_EXCEEDED`       | Hit a limit; `details.limit` is `max_steps` or `timeout` | Shorten the request                 |
| `INTERNAL_ERROR`           | Our fault                                                | Retry later                         |

The conversation is answered with **your** provider key. If none is connected the run fails with `LLM_NOT_CONFIGURED`: the platform's own key is never used for your API calls.

## 4. The event stream

`GET /runs/{id}/events` returns `text/event-stream`. It replays every event from the start, follows the live ones, and ends after `done`.

- **Resume:** send `Last-Event-ID: <n>` (or `?last_event_id=<n>`) and you only get events with a greater id. Ids are sequential per run.
- `204 No Content`: the run is finished and its events are gone (kept about 24 hours). Read `GET /runs/{id}` and the messages instead.
- A `: ping` comment arrives about every 15 seconds. Ignore it. The server sends `retry: 3000`.
- While a run waits for a confirmation the stream **stays open** and continues after the decision.
- Use `fetch` and read the body: the browser `EventSource` cannot send an `Authorization` header. A reader with reconnection is in [frontend-integration.md](frontend-integration.md) section 5.

Wire format:

```text
id: 4
event: message.delta
data: {"type":"message.delta","step_index":0,"text":"Hello "}

```

`data` always has a `type` equal to the `event` name. **Ignore event names you do not know**: new ones can appear without a version change.

| `event`                                        | Extra fields in `data`                                                          | Use it to                                                     |
| ---------------------------------------------- | ------------------------------------------------------------------------------- | ------------------------------------------------------------- |
| `run.created`                                  | `bot_version_id`                                                                | Show "thinking"                                               |
| `message.delta`                                | `step_index`, `text`                                                            | **Append `text` to the assistant's message**                  |
| `tool_call.ready`                              | `step_index`, `call_id`, `skill`, `arguments`                                   | Show "looking it up…" (the assistant decided to call a skill) |
| `tool.result`                                  | `step_index`, `call_id`, `summary` (up to 500 characters)                       | Optional: show that it worked                                 |
| `tool.error`                                   | `step_index`, `call_id`, `error: { code, message }`                             | Optional: show that it failed (the assistant keeps going)     |
| `run.requires_action`                          | `step_index`, `call_id`, `skill`, `arguments`, `input_hash`                     | **Ask the person to confirm** (section 6)                     |
| `usage`                                        | `usage: { input_tokens, output_tokens, cached_input_tokens, reasoning_tokens }` | Optional cost display                                         |
| `error`                                        | `error: { code, message, fault, details? }`                                     | Show the error                                                |
| `run.completed`, `run.failed`, `run.cancelled` | `status`                                                                        | Mark the end (`error` comes just before `run.failed`)         |
| `done`                                         | `status`                                                                        | Last event: close the stream                                  |

`run.step.started` and `run.step.completed` (with `step_index`) also appear; you can ignore them. `arguments` keep the casing your skill declared.

## 5. Acting as the person who is chatting

If your own API already knows who is calling (a token per person), the assistant can call it **as that person**: your API applies that person's own permissions, with nothing new to write on your side. It works with an **http skill** that has `"auth": "user_token"` (section 8).

Hand over the person's token when you open the conversation, or on any message:

```bash
curl -X POST $API/conversations -H "Authorization: Bearer $KEY" -H "Content-Type: application/json" \
  -d '{"end_user":{"token":"1|abc...","expires_at":"2026-12-12T18:00:00Z"}}'

curl -X POST $API/conversations/<conversation_id>/messages -H "Authorization: Bearer $KEY" -H "Content-Type: application/json" \
  -d '{"text":"I need a plumber","end_user":{"token":"2|def..."}}'
```

| Field                 | Rule                                                                                                                                                                |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `end_user.token`      | 8 to 4096 visible characters, no spaces (a Sanctum, JWT or similar token). Any other `end_user` field (such as `id`) is accepted and ignored.                       |
| `end_user.expires_at` | Optional. A date and time **with a zone**, in the future. The platform keeps the token until then and **never longer than 24 hours** after it received it.          |
| Renewing              | A new `end_user` on any message **replaces** the stored one. Send it whenever the person's token is renewed, so a long conversation never runs on an expired token. |
| Errors                | `422 VALIDATION_FAILED` with `details.fields` `end_user`, `end_user.token` or `end_user.expires_at`. Nothing is stored and no run is created.                       |

What happens with it:

- It is stored **encrypted**, tied to that conversation, and deleted with the conversation. It never appears in any answer, event or log.
- It goes **only** to the HTTPS addresses of your own `user_token` skills. Never to a webhook skill, and never through a redirect.
- With no token, an expired one, or when your API answers `401`, the assistant gets `skill.error.auth_required` and asks the person to sign in again. The call is not made.

Use a **short-lived token with limited abilities**, not an administrator's token.

## 6. Confirmation before something changes

A skill with `confirm: true` does not run by itself: the run **stops** and waits for a person to confirm that exact call. It is **on by default for every write**, and cannot be turned off for a write that acts with the person's token.

1. The assistant decides to call a skill with some arguments.
2. The run becomes `requires_action` and the stream sends `run.requires_action` with `call_id`, `skill`, the exact `arguments` and an `input_hash`. **Nothing has been sent to your API.**
3. Your app shows the person what is about to happen and sends their answer.
4. Approved: the call is made and the run continues. Rejected: the assistant is told the person did not confirm (`skill.error.rejected`) and answers accordingly.

List what is waiting (for example after a page reload):

```bash
curl $API/runs/<run_id>/approvals -H "Authorization: Bearer $KEY"
```

```json
{
  "data": [
    {
      "call_id": "call-1",
      "skill": "create_service",
      "status": "pending",
      "input_hash": "…",
      "arguments": { "property_id": "p-7", "description": "Roof leak" },
      "created_at": "…"
    }
  ]
}
```

`status` is `pending`, `approved` or `rejected`. Decide:

```bash
curl -X POST $API/runs/<run_id>/approvals -H "Authorization: Bearer $KEY" -H "Content-Type: application/json" \
  -d '{"call_id":"call-1","decision":"approve","input_hash":"<input_hash>"}'
```

```json
{
  "data": {
    "run": { "id": "…", "status": "in_progress", "…": "…" },
    "approval": {
      "call_id": "call-1",
      "skill": "create_service",
      "status": "approved",
      "input_hash": "…",
      "decided_at": "…",
      "decided_by": "company:<id>"
    }
  }
}
```

`decision` is `"approve"` or `"reject"`. All three fields are required (`422` names the missing one).

- **Send back the `input_hash` you were given.** It ties the decision to those exact arguments; another value is `422 APPROVAL_INVALID` and decides nothing.
- A call is decided **once**. A second answer, even the opposite one, is `409 APPROVAL_ALREADY_DECIDED`.
- Keep the **same stream open**: the run continues on it after the decision.
- Whoever holds your key can decide. The decision records who: `company:<id>` for your key (or `user:<id>` for a person on your team in the console).
- A waiting run waits until it is decided or cancelled (`POST /runs/{id}/cancel`). There is no expiry yet. If a run asks for several confirmations, they come one after another.

Show the person the arguments in plain words, not as JSON, and make rejecting as easy as approving.

## 7. Skills: what your system receives

A **skill** is one thing the assistant may do in your system. You register it once; the assistant decides when to use it from the conversation, and the platform makes the call. What your system answers goes back to the assistant.

> **Skills are registered in the console, not with an API key.** A company key gets `404` on `/company/skills`. The console's server calls those routes (they are listed in [frontend-integration.md](frontend-integration.md) section 7). This section is the contract between the platform and **your** server.

### 7.1 Two kinds

|                                   | **http skill** (`kind: "http"`)                                 | **webhook skill** (`kind: "webhook"`, the default)          |
| --------------------------------- | --------------------------------------------------------------- | ----------------------------------------------------------- |
| What it is                        | A normal call to an API you already have                        | A signed `POST` to an address you build for the platform    |
| Code on your side                 | None, if your API already does what you need                    | A small handler that checks the signature and answers       |
| Method                            | `GET`, `POST`, `PUT`, `PATCH` or `DELETE`                       | Always `POST`                                               |
| Arguments go in                   | The path (`{id}`), the query (`GET`, `DELETE`) or the JSON body | A JSON envelope that also carries ids and the skill version |
| Can act as the person (section 5) | **Yes**                                                         | No, never                                                   |

### 7.2 The definition

| Field          | Required | Meaning                                                                                                                                                            |
| -------------- | -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `slug`         | yes      | The name the assistant sees. 2 to 64 characters: lower case letters, digits and `_`, starting with a letter. Unique in your company. Cannot be changed.            |
| `description`  | yes      | What the assistant **reads** to decide when to use it. 10 to 2000 characters. Write 3 or 4 sentences: what it does, when to use it, when not to.                   |
| `url`          | yes      | **HTTPS only**, on a public host (no `localhost`, `.local`, `.internal`, no `user:password@`), up to 2048 characters. An http skill may have `{name}` in the path. |
| `input_schema` | yes      | The arguments, as a strict JSON Schema (below).                                                                                                                    |
| `kind`         | no       | `webhook` (default) or `http`. Cannot be changed.                                                                                                                  |
| `method`       | no       | `POST` for a webhook. For http: `GET`, `POST` (default), `PUT`, `PATCH`, `DELETE`.                                                                                 |
| `access`       | no       | `read` or `write`. Default `read` for `GET`, `write` otherwise. Say `read` for a search that uses `POST`.                                                          |
| `auth`         | no       | `none` (default) or `user_token` (http only): the call carries the person's token.                                                                                 |
| `confirm`      | no       | Ask the person before each call (section 6). Default **on for a `write`**, off for a `read`. Cannot be off for a write with `user_token`.                          |
| `timeout_ms`   | no       | 1000 to 30000. Default 5000.                                                                                                                                       |
| `idempotent`   | no       | `true` if repeating the call is harmless. Only then a failed call is retried once.                                                                                 |
| `enabled`      | no       | When editing: `false` stops the assistant from using it without deleting it.                                                                                       |

A company can have 50 skills. A change to the description, address, method, access, `auth`, `confirm`, schema, timeout or `idempotent` creates a new `version` (a webhook sends it).

> A webhook skill's `access` defaults to `write`, so it **asks for confirmation by default**. Register it with `"confirm": false` if it should run without asking.

**The arguments schema** is checked when you save it:

```json
{
  "type": "object",
  "additionalProperties": false,
  "properties": {
    "property_id": { "type": "string", "description": "Id of the property" },
    "notes": { "type": ["string", "null"], "description": "Optional" }
  },
  "required": ["property_id", "notes"]
}
```

- `"additionalProperties": false` at every object, and **every property in `required`**. An optional one is `["string", "null"]`: the assistant sends `null` when it has nothing to say.
- Types: `string`, `number`, `integer`, `boolean`, `array` (with `items`), nested `object`; a scalar may have an `enum` (up to 50 values). Add a `description` to each property.
- Not allowed: `$ref`, `oneOf`, `anyOf`, `pattern`, anything else. At most 30 properties per object, 4 levels, 16 KB.

### 7.3 What an http skill sends

| Part                                          | Where it goes                                                                                                                                   |
| --------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| `{name}` in the `url`                         | The argument of that name, URL-encoded. It must be a **required, non-null** argument; an empty value, `.` or `..` is refused.                   |
| The other arguments of a `GET` or `DELETE`    | The **query**. Lists repeat (`tags=a&tags=b`), `null` is left out. Only plain values and lists of them fit, so the schema is refused otherwise. |
| The other arguments of `POST`, `PUT`, `PATCH` | The **JSON body**. Optional arguments left empty arrive as `null`: read `null` as "not sent".                                                   |

Example: `url` `https://api.yourcompany.com/v1/properties/{property_id}/services`, method `POST`, arguments `property_id: "p-7"` and `description: "Roof leak"` become `POST /v1/properties/p-7/services` with the body `{"description":"Roof leak"}`.

The assistant **chains** skills by itself (it looks a property up, reads the id, then creates the service). Register both.

Headers your API receives:

| Header                                                 | Value                                                                         |
| ------------------------------------------------------ | ----------------------------------------------------------------------------- |
| `Content-Type`, `Accept`                               | `application/json`                                                            |
| `Authorization: Bearer <token>`                        | Only with `auth: "user_token"`: the person's token.                           |
| `Idempotency-Key`                                      | On every `POST`. The same value on a retry, so a retry does not create twice. |
| `webhook-id`, `webhook-timestamp`, `webhook-signature` | The platform's signature (7.5). Optional to check on an http skill.           |

### 7.4 What a webhook skill sends

A signed `POST` with this JSON body:

```json
{
  "call_id": "call-1",
  "skill": "create_service",
  "version": 3,
  "arguments": { "address": "Calle 1", "notes": null },
  "mode": "live",
  "run_id": "…",
  "conversation_id": "…"
}
```

Check the signature first, read `arguments` **tolerantly** (ignore fields you do not know), do the work and answer `2xx` with JSON. `mode` is `test` for a console test call. Use `webhook-id` as an idempotency key: it is the same on a retry.

### 7.5 Verify the signature

Every call is signed with the skill's **signing secret** (`whsec_...`), shown **once** when the skill is created or its secret rotated. It follows [Standard Webhooks](https://www.standardwebhooks.com/): HMAC-SHA256, base64, over `{webhook-id}.{webhook-timestamp}.{raw body}`, the key being the base64 part of the secret.

```js
import { createHmac, timingSafeEqual } from "node:crypto";

// `rawBody` is the exact text received (for a GET it is the empty string). Do not re-serialize the JSON.
export function verify({ secret, headers, rawBody, toleranceSeconds = 300 }) {
  const id = headers["webhook-id"];
  const timestamp = headers["webhook-timestamp"];
  const signature = headers["webhook-signature"];
  if (!id || !timestamp || !signature) return false;
  if (Math.abs(Date.now() / 1000 - Number(timestamp)) > toleranceSeconds) return false;
  const key = Buffer.from(secret.replace(/^whsec_/, ""), "base64");
  const expected = createHmac("sha256", key)
    .update(`${id}.${timestamp}.${rawBody}`)
    .digest("base64");
  return signature.split(" ").some((part) => {
    const [version, value] = part.split(",");
    if (version !== "v1" || !value) return false;
    const given = Buffer.from(value);
    const wanted = Buffer.from(expected);
    return given.length === wanted.length && timingSafeEqual(given, wanted);
  });
}
```

Rotating the secret shows a new one once and the old one **stops at once** (no overlap period yet).

### 7.6 How your answer is treated

| Your answer                                 | What the assistant gets                                                                                                                      |
| ------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| `2xx` with JSON                             | The JSON.                                                                                                                                    |
| `2xx` empty (`204`)                         | `null`.                                                                                                                                      |
| `2xx` with plain text                       | The text.                                                                                                                                    |
| More than 64 KB                             | Cut: `{ "truncated": true, "content": "…" }`.                                                                                                |
| `4xx`                                       | An error with the start of **your answer's body** (500 characters), so it can correct itself. Never retried. Put no secrets in error bodies. |
| `3xx`                                       | An error. Redirects are **never** followed.                                                                                                  |
| `5xx`, no answer in time, or a dropped link | An error. Retried **once** only if the skill is `idempotent`, with the same `webhook-id`.                                                    |

A failing skill never breaks the conversation: the assistant is told and decides what to say. After 3 failures of one skill, or 6 in a run, it stops calling it in that run.

The platform only calls **HTTPS** addresses that resolve to public addresses and connects to the address it checked; a private, local or cloud-metadata address is refused. To try a local server, expose it with a tunnel that gives a public HTTPS address.

The error names the assistant sees (in `tool.error` events too):

| Name                             | When                                                                      |
| -------------------------------- | ------------------------------------------------------------------------- |
| `skill.error.not_allowed`        | The skill does not exist, is off, or is not yours                         |
| `skill.error.schema`             | The arguments do not fit the schema, or cannot be placed in the URL/query |
| `skill.error.http`               | Your address answered `4xx`, `5xx` or a redirect, or could not be reached |
| `skill.error.timeout`            | No answer in time                                                         |
| `skill.error.blocked`            | The address is not allowed (not HTTPS, or a private address)              |
| `skill.error.auth_required`      | The person's token is missing, expired, or your API answered `401`        |
| `skill.error.approval_required`  | A skill needing confirmation did not get one (a safety net)               |
| `skill.error.rejected`           | The person did not confirm                                                |
| `skill.error.retry_cap_exceeded` | The skill failed too many times in this run                               |

### 7.7 Try a skill

The console's **test** action (`POST /company/skills/{id}/test` with `{ "arguments": { … } }`) sends **one real call** with arguments you write (up to 16 KB, checked against the schema), signed like a real one (`mode: "test"` in a webhook), and returns `{ ok, status, duration_ms, message }`. It is a real call: if the skill creates something, the test creates it. It never carries a person's token, so a `user_token` skill normally answers `401` in a test. It is not retried and does not ask for confirmation.

## 8. Example: create a service as the person

Two http skills let the assistant find a property by its code and then create a service for it, as the person who is chatting, after they confirm.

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

## 9. Limits

| What                              | Limit                                            |
| --------------------------------- | ------------------------------------------------ |
| A message                         | 1 to 8000 characters                             |
| A run                             | 10 steps, 120 seconds of working time            |
| Failures of one skill in a run    | 3 (then it is not called again); 6 across skills |
| Skills per company                | 50                                               |
| Skill description                 | 10 to 2000 characters                            |
| Skill address                     | HTTPS, up to 2048 characters                     |
| Arguments schema                  | 30 properties per object, 4 levels, 16 KB        |
| Skill timeout                     | 1 to 30 seconds (default 5)                      |
| What your address may answer      | 64 KB (more is cut)                              |
| The person's token                | 8 to 4096 characters, kept at most 24 hours      |
| A tool result in the event stream | A summary of up to 500 characters                |

## 10. Not available yet

| What                                                                      | Today                                                                            |
| ------------------------------------------------------------------------- | -------------------------------------------------------------------------------- |
| Registering or editing **skills with an API key**                         | Console only                                                                     |
| A fixed credential for a skill (an API key header, an auto-renewed token) | Only the person's token. A skill that needs another credential must be a webhook |
| Importing skills from an OpenAPI file                                     | Register each one by hand                                                        |
| Skills that answer later (async)                                          | The call must answer inside its timeout (30 s at most)                           |
| An expiry for a confirmation, and choosing per skill who may confirm      | A waiting run waits until decided or cancelled                                   |
| `Idempotency-Key` on `POST /conversations/{id}/messages`                  | A retried message creates a second run                                           |
| Listing conversations with a key                                          | Keep the ids you create                                                          |
| Providers other than Google                                               | A call that needs another provider fails with `LLM_NOT_CONFIGURED`               |
| Rules and limits applied to answers                                       | Saved in the console but not enforced yet                                        |
| Overlap when rotating a signing secret; separate test and live skills     | The old secret stops at once; calls from a conversation are always live          |
| Messaging channels (widget, WhatsApp, Telegram), handoff, memory          | Not built                                                                        |
