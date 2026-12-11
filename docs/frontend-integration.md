# Frontend integration guide (MVP)

> Looking for how a _company_ gets started (sign-up, approval, keys)? See [company-onboarding.md](company-onboarding.md). For the API a company uses from its own server (including skills), see [api-reference.md](api-reference.md).

How a web front end talks to the chatbot API. This is the **MVP surface**: one tenant, one bot, one shared API key, Gemini as the model. It is a strict subset of the planned `/api/v1`: routes, envelope and event names will not change when real authentication arrives (F2).

## 1. Ground rules

| Topic      | Rule                                                                                                                                                             |
| ---------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Base URL   | `https://<host>/api/v1` (local: `http://localhost:3000/api/v1`)                                                                                                  |
| Auth       | `Authorization: Bearer <API_KEY>` on every route except `GET /health`                                                                                            |
| Format     | JSON in and out, `Content-Type: application/json`                                                                                                                |
| Dates      | ISO-8601 UTC, for example `2026-12-10T15:26:18.000Z`                                                                                                             |
| Casing     | `snake_case` in every JSON field and event                                                                                                                       |
| CORS       | Only the origins listed in the server's `CORS_ORIGINS` are allowed. Ask the backend to add your dev/prod origin.                                                 |
| Request id | Send `X-Request-Id` (8 to 64 chars `A-Za-z0-9._-`) or let the server generate one. It is echoed in the header and in `meta.request_id`. Quote it in bug reports. |

> **Security note.** The API key is a shared secret. A key shipped inside a browser bundle is public. For the MVP demo that is accepted; for anything real, call the API from your own backend (BFF) and keep the key there. Per-user end-user tokens arrive in F2.

## 2. Envelope

Success:

```json
{ "data": {}, "meta": { "request_id": "7424fd3c-4c80-480a-9b6b-3fd9d29b2dc2" } }
```

Error (the same shape on every route, including unknown routes):

```json
{
  "error": {
    "code": "VALIDATION_FAILED",
    "message": "text must be a non-empty string ...",
    "details": { "fields": ["text"] }
  },
  "meta": { "request_id": "..." }
}
```

`code` is stable and safe to branch on. `message` is for humans and may change.

| HTTP | `code`               | When                                                            |
| ---- | -------------------- | --------------------------------------------------------------- |
| 401  | `UNAUTHENTICATED`    | Missing, malformed or wrong key (all answer identically)        |
| 404  | `RESOURCE_NOT_FOUND` | Unknown route, conversation or run, or an id that is not a UUID |
| 422  | `VALIDATION_FAILED`  | Bad JSON or bad body. `details.fields` lists the failing fields |
| 500  | `INTERNAL_ERROR`     | Our fault. Retry later and report the `request_id`              |

Failures of the model itself do **not** come as HTTP errors: the run ends `failed` and carries the error (section 4).

## 3. Endpoints

### `GET /health` (no auth)

`200` `{ "data": { "status": "ok" } }`

### `POST /conversations`

Creates a conversation. The body is optional: `{ "end_user": { "token": "...", "expires_at": "<ISO date with zone>" } }` hands over the signed-in person's token so skills can act as them (see [company-onboarding.md](company-onboarding.md) section 9.6). `201`:

```json
{ "data": { "id": "<uuid>", "status": "bot", "created_at": "..." } }
```

### `POST /conversations/{id}/messages`

Sends a user message. The model is **never** called inside this request: it creates a _run_ that a worker executes. Answer is immediate, `202`:

```json
{
  "data": {
    "run": { "id": "<uuid>", "status": "queued", "conversation_id": "<uuid>" },
    "message": { "id": "<uuid>" }
  }
}
```

Body: `{ "text": "..." }`, 1 to 8000 characters, not blank. An optional `end_user` (same shape as above) replaces the stored person's token. Then open the events stream for `run.id` (section 5).

### `GET /conversations/{id}/messages`

The history, oldest first. Only what a chat UI shows (`user` and `assistant`):

```json
{
  "data": [
    {
      "id": "<uuid>",
      "role": "user",
      "parts": [{ "type": "text", "text": "Hi" }],
      "run_id": "<uuid>",
      "created_at": "..."
    },
    {
      "id": "<uuid>",
      "role": "assistant",
      "parts": [{ "type": "text", "text": "Hello!" }],
      "run_id": "<uuid>",
      "created_at": "..."
    }
  ]
}
```

`parts` is a list of typed parts, never a bare string. Today only `{ "type": "text", "text" }` is produced; render unknown part types gracefully (skip or show nothing), because `card` and `options` parts are planned.

### `GET /runs/{id}`

```json
{
  "data": {
    "id": "<uuid>",
    "status": "completed",
    "conversation_id": "<uuid>",
    "cancel_requested": false,
    "error": null,
    "created_at": "...",
    "started_at": "...",
    "finished_at": "..."
  }
}
```

### `GET /runs/{id}/approvals` and `POST /runs/{id}/approvals`

A skill with `confirm` makes the run wait (`requires_action`) until a person decides each call. `GET` lists the run's calls that asked for confirmation:

```json
{
  "data": [
    {
      "call_id": "call-1",
      "skill": "create_service",
      "status": "pending",
      "input_hash": "<hash>",
      "arguments": { "property_id": "p-7" },
      "created_at": "..."
    }
  ]
}
```

`POST` decides one: body `{ "call_id", "decision": "approve" | "reject", "input_hash" }` (all three required, `422` naming the field otherwise). `200` returns `{ "run": ..., "approval": { call_id, skill, status, input_hash, decided_at, decided_by } }` and the run goes back to `in_progress`. `422 APPROVAL_INVALID`: the hash is not the one of the waiting call. `409 APPROVAL_ALREADY_DECIDED`: it was decided already. `409 INVALID_STATE_TRANSITION`: the run is not waiting any more. Details: [company-onboarding.md](company-onboarding.md) section 9.7.

### `POST /runs/{id}/cancel`

Stops a run. Returns the run. Safe to call twice; on a finished run it changes nothing. A queued run becomes `cancelled` at once; a running one is stopped at its next safe point and the **partial answer is kept** in the history. **Closing the stream never cancels a run**: only this call does.

## 4. Run lifecycle

```
queued -> in_progress -> completed
                      -> failed       (error is set)
                      -> cancelled
```

`requires_action` appears when a skill asks for a person's confirmation: the run is not finished, it is waiting. It goes back to `in_progress` when the call is approved or rejected (`POST /runs/{id}/approvals`), and a cancel ends it. The 120-second run limit does not count the time spent waiting.

Terminal statuses: `completed`, `failed`, `cancelled`.

A failed run has `error: { code, message, details? }`:

| `error.code`               | Meaning                                                                    | Suggested UI                              |
| -------------------------- | -------------------------------------------------------------------------- | ----------------------------------------- |
| `LLM_KEY_INVALID`          | The model provider rejected the key (the company's own, or the platform's) | "Service misconfigured", tell the backend |
| `LLM_NOT_CONFIGURED`       | The company has no usable provider connected (or not supported yet)        | "Connect your AI provider"                |
| `LLM_QUOTA_EXCEEDED`       | Provider quota or rate limit                                               | "Busy, try again in a moment"             |
| `LLM_PROVIDER_UNAVAILABLE` | Provider down or unreachable                                               | "Try again", offer retry                  |
| `RUN_LIMIT_EXCEEDED`       | Hit a limit; `details.limit` is `max_steps`, `timeout` or `token_budget`   | "That took too long, try again"           |
| `INTERNAL_ERROR`           | Our fault                                                                  | "Something went wrong", offer retry       |

## 5. Streaming the answer (SSE)

`GET /runs/{id}/events` returns `text/event-stream`. It replays every event from the start, then follows live events, and ends after the `done` event.

- **Resume**: send `Last-Event-ID: <n>` (or `?last_event_id=<n>`) and you get only events with a greater id. Nothing is lost or repeated. Ids are sequential **per run**.
- `204 No Content`: the run is finished and its events are gone (retained for about 24 h). Read `GET /runs/{id}` and `GET /conversations/{id}/messages` instead.
- A `: ping` comment arrives every ~15 s to keep proxies from closing the connection. Ignore it.
- The server sends `retry: 3000`.

Wire format:

```
id: 4
event: message.delta
data: {"type":"message.delta","step_index":0,"text":"Hello "}

```

### Event catalogue

`data` always has a `type` equal to the `event` name.

| `event`              | Extra fields in `data`                                                          | Use it to                                        |
| -------------------- | ------------------------------------------------------------------------------- | ------------------------------------------------ |
| `run.created`        | `bot_version_id`                                                                | Show "thinking"                                  |
| `run.step.started`   | `step_index`                                                                    | Ignore (or log)                                  |
| `message.delta`      | `step_index`, `text`                                                            | **Append `text` to the assistant bubble**        |
| `run.step.completed` | `step_index`, `usage`                                                           | Ignore                                           |
| `usage`              | `usage: { input_tokens, output_tokens, cached_input_tokens, reasoning_tokens }` | Optional cost display                            |
| `error`              | `error: { code, message, fault, details? }`                                     | Show the error                                   |
| `run.completed`      | `status`                                                                        | Mark finished                                    |
| `run.failed`         | `status`                                                                        | Mark failed (an `error` event comes just before) |
| `run.cancelled`      | `status`                                                                        | Mark cancelled                                   |
| `done`               | `status`                                                                        | Last event: close the stream                     |

Events of runs that use skills (the `data` fields; `arguments` keep the casing your skill declared):

| `event`               | Extra fields in `data`                                      | Use it to                                                       |
| --------------------- | ----------------------------------------------------------- | --------------------------------------------------------------- |
| `tool_call.ready`     | `step_index`, `call_id`, `skill`, `arguments`               | Show "looking up..." (the assistant decided to call a skill)    |
| `tool.result`         | `step_index`, `call_id`, `summary` (up to 500 characters)   | Optional: show that it worked                                   |
| `tool.error`          | `step_index`, `call_id`, `error: { code, message }`         | Optional: show that it failed (the assistant keeps going)       |
| `run.requires_action` | `step_index`, `call_id`, `skill`, `arguments`, `input_hash` | **Ask the person to confirm**, then `POST /runs/{id}/approvals` |

The stream stays open while the run waits (with `: ping` lines) and continues after the decision. `tool_call.delta` is defined for later; ignore unknown names safely.

**Always handle unknown event types by ignoring them.** New ones can appear without a version change.

### Why not `EventSource`

The browser `EventSource` cannot send an `Authorization` header, and putting the key in the URL would leak it into logs. Use `fetch` and read the stream:

```ts
type RunEvent = { id: number; event: string; data: Record<string, unknown> };

async function* streamRun(
  baseUrl: string,
  apiKey: string,
  runId: string,
  signal: AbortSignal,
  lastEventId = 0,
): AsyncGenerator<RunEvent> {
  const res = await fetch(`${baseUrl}/runs/${runId}/events`, {
    headers: {
      Authorization: `Bearer ${apiKey}`,
      ...(lastEventId ? { "Last-Event-ID": String(lastEventId) } : {}),
    },
    signal,
  });
  if (res.status === 204) return; // finished, nothing to replay
  if (!res.ok || !res.body) throw new Error(`events failed: ${res.status}`);

  const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = "";
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return;
    buffer += value;
    const blocks = buffer.split("\n\n");
    buffer = blocks.pop() ?? "";
    for (const block of blocks) {
      const lines = block.split("\n");
      const field = (name: string) =>
        lines
          .find((l) => l.startsWith(`${name}:`))
          ?.slice(name.length + 1)
          .trim();
      const event = field("event");
      if (!event) continue; // comment (": ping") or retry line
      yield { id: Number(field("id")), event, data: JSON.parse(field("data") ?? "{}") };
      if (event === "done") return;
    }
  }
}
```

### Putting it together

```ts
const BASE = "http://localhost:3000/api/v1";
const headers = { Authorization: `Bearer ${API_KEY}`, "Content-Type": "application/json" };

const conversation = (
  await (await fetch(`${BASE}/conversations`, { method: "POST", headers })).json()
).data;

async function send(text: string, onDelta: (t: string) => void) {
  const res = await fetch(`${BASE}/conversations/${conversation.id}/messages`, {
    method: "POST",
    headers,
    body: JSON.stringify({ text }),
  });
  if (!res.ok) throw (await res.json()).error; // { code, message, details }
  const runId = (await res.json()).data.run.id;

  let last = 0;
  const controller = new AbortController();
  for (let attempt = 0; attempt < 5; attempt += 1) {
    // reconnect on network drop
    try {
      for await (const e of streamRun(BASE, API_KEY, runId, controller.signal, last)) {
        last = e.id;
        if (e.event === "message.delta") onDelta(String(e.data.text));
        if (e.event === "error") throw e.data.error;
      }
      break; // reached done
    } catch (err) {
      if (controller.signal.aborted) return;
      await new Promise((r) => setTimeout(r, 1000 * (attempt + 1)));
    }
  }
  return runId;
}
```

A **Stop** button calls `POST /runs/{id}/cancel`; do not just abort the fetch (that only stops listening).

If you reload the page mid-answer, call `GET /conversations/{id}/messages` for what is already stored and `GET /runs/{id}` to see whether the last run is still going; if it is, reopen the stream (it replays from the start).

## 6. Try it with curl

```bash
BASE=http://localhost:3000/api/v1; KEY=<API_KEY>
CONV=$(curl -s -X POST $BASE/conversations -H "Authorization: Bearer $KEY" | jq -r .data.id)
RUN=$(curl -s -X POST $BASE/conversations/$CONV/messages -H "Authorization: Bearer $KEY" \
  -H 'Content-Type: application/json' -d '{"text":"Hello"}' | jq -r .data.run.id)
curl -N $BASE/runs/$RUN/events -H "Authorization: Bearer $KEY"
```

## 7. Accounts, console data and conversations per user

Everything below is stored in PostgreSQL. The browser never calls the API: the front's **server** (NextAuth `authorize`, route handlers, server actions) does, with the shared `Authorization: Bearer <key>`, and names the signed-in person with the header `X-User-Id: <user id>`. The id comes from the `user.id` that `POST /auth/login` returned (keep it in the NextAuth session/JWT). Never take it from the browser. A missing, malformed or unknown `X-User-Id` on a route that needs one is `401 UNAUTHENTICATED`.

Roles: `company` (a company admin) and `super` (platform team). A resource outside the caller's scope is **404**, never 403: a company user calling a platform route gets 404.

### Sign-in (use these from NextAuth's Credentials `authorize` and from the sign-up page)

| Route                 | Body                           | Success                                                   |
| --------------------- | ------------------------------ | --------------------------------------------------------- |
| `POST /auth/register` | `{ company, email, password }` | `201` `{ user, company }`. The company starts `pending`.  |
| `POST /auth/login`    | `{ email, password }`          | `200` `{ user, company }` (`company` is `null` for staff) |

- `user` = `{ id, email, role, company_id }`. It never carries the password or its hash.
- Errors: `409 CONFLICT` (email already registered, any letter case), `422 VALIDATION_FAILED` (`details.fields` names the field; password is 8 to 128 characters), `401 UNAUTHENTICATED` with the same message for a wrong password and an unknown email, `429 RATE_LIMIT_EXCEEDED` after 10 failed logins for one email (15 minutes).
- The API keeps no session. NextAuth owns the session; the API trusts the `X-User-Id` your server sends.
- Staff accounts are created with a command, never over HTTP (see section 9).

### Who am I, and settings

| Route              | Notes                                                                                                           |
| ------------------ | --------------------------------------------------------------------------------------------------------------- |
| `GET /me`          | `{ user, company }`                                                                                             |
| `GET /me/settings` | `{ settings }`: the object saved before, or `null`                                                              |
| `PUT /me/settings` | Body `{ settings: { ... } }`. Any JSON object up to 16 KB: the front owns its shape (tone, accent, starters...) |

### Platform team (`super`)

`GET /companies`, `GET /companies/{id}`, `POST /companies/{id}/approve` (optional body `{ cap: { rpm, monthly_tokens } }`), `POST /companies/{id}/reject` and `/suspend` (body `{ reason }`, up to 300 characters), `POST /companies/{id}/reactivate`, `PUT /companies/{id}/cap` (body `{ cap: { rpm, monthly_tokens } }`), `GET /log` (latest 60 entries `{ id, at, text }`).

### The signed-in company (`company`)

`GET /company`, `POST /company/acknowledge` (clears the one-time `notice`), `POST /company/resubmit` (only when `rejected`), `PUT /company/rules` (body `{ rules: { only_my_business, no_prices, handoff, hide_personal_data, extra }, limits: { rpm, monthly_tokens } }`; limits are clamped under `cap`), `GET /models` (providers and models from the database; `?provider=` filters), `GET|PUT|DELETE /company/byok` (`PUT` body `{ provider, model, secret }`), `POST /company/byok/models` (`{ provider, secret? }`: tries each catalog model with the key, and adds the models the provider itself lists for it, untried with `available: null`), `POST /company/byok/test` (optional body `{ provider, model, secret }` to test a key before saving it; answers a report `{ ok, provider, model, duration_ms, error? }`). The company's own `mk_live_` key reaches `/models`, `/company/byok` and `/skills` too; see [api-reference.md](api-reference.md).

`rules`, `limits` and `byok` need the company to be `approved` (otherwise `422`). **BYOK:** the provider key is stored **encrypted** in the database (AES-256-GCM, tied to the company, with the server's `SECRETS_KEK`), and only the provider, the model and the last four characters are ever returned. If the server has no `SECRETS_KEK`, saving a key answers `500` and stores nothing. A conversation started with a company key answers with that company's own key; the console chat falls back to the platform's model when no key is connected (see "Company API keys" below).

### User management (platform team) and own password

| Route                                 | Who     | Notes                                                                                                                                                             |
| ------------------------------------- | ------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /users`                          | `super` | Every account: `{ id, email, role, company_id, company_name, disabled, created_at }`. No hashes.                                                                  |
| `POST /users`                         | `super` | Body `{ email, password }`. Creates a **platform team** account (`201`). Company accounts only come from sign-up.                                                 |
| `POST /users/{id}/password`           | `super` | Body `{ password }`. Sets a new password for any account.                                                                                                         |
| `POST /users/{id}/disable` / `enable` | `super` | A disabled account cannot sign in and every call with its session answers `401` at once. You cannot disable yourself or the last active platform account (`422`). |
| `POST /me/password`                   | anyone  | Body `{ current_password, new_password }`. `422` with `details.fields` `current_password` or `new_password`.                                                      |

Passwords are 8 to 128 characters. Every one of these writes a line in the activity log.

### Company API keys (`mk_live_...`)

A company calls the chat routes with its own key as `Authorization: Bearer mk_live_...`. It works while the key is not revoked and the company is `approved`; otherwise `401`.

- The key's company **is** the tenant: it only reaches conversations and runs opened with its own keys. Another company's (or the console's) ids answer `404`.
- Allowed: `POST /conversations`, `GET|POST /conversations/{id}/messages`, `PATCH|DELETE /conversations/{id}`, `GET /runs/{id}`, `POST /runs/{id}/cancel`, `GET /runs/{id}/events`, `GET|POST /runs/{id}/approvals`. Not `GET /conversations` (the list is per console user).
- Everything else (sign-in, users, companies, keys, settings) answers `404`, and an `X-User-Id` header with a company key is `401`.
- The model that answers is the company's own (BYOK, Google only today). With no provider connected the run ends `failed` with `LLM_NOT_CONFIGURED` (`422` class, tenant fault): there is **no** fallback to the platform's key. Chat started from the company's own console (the shared key with `X-User-Id`) may still use the platform provider.
- If the provider rejects the company's key the run ends `failed` with `LLM_KEY_INVALID`. The worker process (when run separately from the API) also needs `SECRETS_KEK`, the same value as the API's, to open stored keys.

Walkthrough for the company's developers: [company-onboarding.md](company-onboarding.md) section 7.

### Skills (company console and company API key)

The company's own capabilities for the assistant. Two callers reach these routes and see the same data: the console's shared key with `X-User-Id` of a **company** user, and the company's own `mk_live_` key (`Authorization: Bearer mk_live_...`, no `X-User-Id`), so a company can register and manage skills from its own systems. Platform staff get `404`, and another company's skill ids answer `404`. There are no per-key scopes yet: any active key of the company can manage its skills. Creating, editing, rotating and testing need the company to be `approved` (otherwise `422`). All of them need `SECRETS_KEK` on the server (otherwise `500`).

| Route                             | Body                                                                                                                      | Answer                                                                             |
| --------------------------------- | ------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------- |
| `GET /skills`                     | -                                                                                                                         | `[ skill ]`, ordered by `slug`                                                     |
| `POST /skills`                    | `{ slug, description, url, input_schema, kind?, method?, access?, auth?, confirm?, timeout_ms?, idempotent? }`            | `201` `{ skill, secret, advice }`. **`secret` (`whsec_...`) is shown once.**       |
| `PATCH /skills/{id}`              | any of `description`, `url`, `method`, `access`, `auth`, `confirm`, `input_schema`, `timeout_ms`, `idempotent`, `enabled` | `{ skill, advice }`. A change to what the assistant sees or calls bumps `version`. |
| `DELETE /skills/{id}`             | -                                                                                                                         | `{ id, deleted: true }`                                                            |
| `POST /skills/{id}/rotate-secret` | -                                                                                                                         | `{ skill, secret }`. The old secret stops working at once.                         |
| `POST /skills/{id}/test`          | `{ arguments }`                                                                                                           | `{ ok, status, duration_ms, message }`. Sends a signed call with `mode: "test"`.   |

A `skill` is `{ id, slug, description, url, kind, method, access, auth, confirm, input_schema, timeout_ms, idempotent, enabled, version, created_at, updated_at }`. `kind` is `webhook` (the default: the platform's signed `POST` envelope) or `http` (a plain call to an API the company already has, with `{param}` in the path, `method`, and optionally `auth: "user_token"` to act with the person's token). `access` is `read` or `write`; `confirm` (default on for a write) makes the run wait for a person to approve each call (`/runs/{id}/approvals`). The signing secret is never part of it, not even sealed. `slug` matches `^[a-z][a-z0-9_]{1,63}$` (no `__`) and is the tool name the model sees. `url` must be `https` and public (a name or address that resolves to a private range is refused at call time as well). `input_schema` must be in the strict subset: `type: "object"`, `additionalProperties: false`, every property listed in `required`, an optional one written as `["string", "null"]`; keywords outside `type`, `description`, `enum`, `items`, `properties`, `required`, `additionalProperties` are refused. A company may have 50 skills. Errors: `422 VALIDATION_FAILED` with `details.fields` (`slug`, `description`, `url`, `input_schema`, `timeout_ms`, `arguments`), `409 CONFLICT` for a taken `slug`.

How the assistant uses them, what the company's server receives and how it verifies the signature: [company-onboarding.md](company-onboarding.md) section 6b and [api-reference.md](api-reference.md).

### Activity log (platform team and company)

`GET /activity` with `X-User-Id`. The platform team (`super`) sees every company and may add `?company_id=` to narrow to one. A company user sees only their own company, and another company's `company_id` answers `404`. Filters (`end_user_id`, `conversation_id`, `kind`, `severity`), pagination, the event shape and the event kinds are the same as for the company key: see [api-reference.md](api-reference.md#activity-log).

Conversations made in the console's own chat belong to the console's tenant, not to a company: only the platform team sees those events. A company sees the traffic that came through its own API key.

### Platform API keys (both roles)

`GET /keys` (a company sees its own; staff may add `?company_id=`), `POST /keys` (body `{ label }`; staff also send `company_id`), `POST /keys/{id}/revoke`. The response to `POST /keys` is `{ key, secret }`: **the secret is shown once and cannot be read again** (only its SHA-256 is stored). Keys can only be created for `approved` companies.

### Conversations per user

Send `X-User-Id` on the chat routes and each thread is saved under that user:

- `POST /conversations` stores the owner. `GET /conversations` lists the caller's threads, most recently active first: `{ id, title, status, created_at, updated_at }` (`401` without `X-User-Id`).
- `PATCH /conversations/{id}` with `{ title }` (1 to 120 characters) renames it.
- Messages, runs, events and cancel of a thread owned by someone else (or by anyone, when the caller sends no `X-User-Id`) answer **404**. Threads created without a user stay reachable without one, as before.
- `DELETE /conversations/{id}` removes the thread with its messages, runs and steps, for good (`200` `{ id, deleted: true }`; `404` for anyone but the owner). A run still in progress for that thread ends in an error. Retention policies and bulk erasure belong to F9.

## 8. What the MVP does not have (yet)

| Missing                               | Planned | Effect on the front                                                       |
| ------------------------------------- | ------- | ------------------------------------------------------------------------- |
| Per-tenant HMAC auth, end-user tokens | F2      | One shared key; no per-user isolation. Do not expose real user data.      |
| `Idempotency-Key`                     | F5      | A retried `POST .../messages` creates a second run. Do not auto-retry it. |
| Rate limits (except login)            | F5      | Debounce sends in the UI                                                  |
| Handoff to a person, memory           | F6      | The bot has no handoff and no memory across conversations                 |
| OpenAPI document, SDK                 | F5      | This guide is the contract                                                |
| Message limit                         | -       | 8000 characters per message                                               |

## 9. Backend: running the MVP

```bash
cp .env.example .env            # fill API_KEY, GEMINI_API_KEY, CORS_ORIGINS, DATABASE_URL, REDIS_URL
pnpm infra:up                   # Postgres + Redis (needs Docker), or point the URLs to your own
pnpm db:migrate                 # needs DATABASE_MIGRATION_URL (schema owner)
pnpm api                        # terminal 1: HTTP API, default port 3000
pnpm worker                     # terminal 2: executes runs and calls Gemini
```

The API and the worker are separate processes and **both** must run: the API only accepts messages and streams events; the worker answers. They share Postgres and Redis. `DEFAULT_TENANT_ID` and `DEFAULT_BOT_VERSION_ID` must be the same in both (the defaults already are).

### Create the platform account (once per environment)

Staff accounts are made with a command, not an endpoint. It needs the same `DATABASE_URL` as the API (the migrations create the tables on every start):

```bash
SUPER_EMAIL=you@example.com SUPER_PASSWORD='a-long-password' \
DATABASE_URL='<the database URL>' \
pnpm --filter @chatbot/api create:super
```

Render's free plan has no shell, so run it from your machine against the Neon URL.
