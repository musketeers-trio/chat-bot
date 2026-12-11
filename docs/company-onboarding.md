# Connecting a company: from sign-up to first conversation

> Looking for the reference (every route, field, error and event)? See [api-reference.md](api-reference.md).

For the people at a company that wants to use the assistant, and for the Musk team that approves it. This describes what works **today**. Anything that does not work yet is marked **Not available yet**, so nobody builds on it by mistake.

There are two ways to use it: the **console** (a web app, for people) and the **API** (for your own app or server, with your API key).

`<console>` below is the address of the web console (the front).

## The path in one look

```text
1. Sign up            ->  company is "in review"
2. Musk team approves ->  console opens
3. Create an API key  ->  shown once, copy it
4. Connect your AI provider (Google today)
5. Set rules and limits (saved; not enforced yet)
6. Try the chat       ->  <console>/
7. Call the API from your app with your key
```

## 1. Sign up

1. Open `<console>/registro`.
2. Fill in: **company name** (2 to 80 characters), **work email** and **password** (8 to 128 characters).
3. You are signed in and see "Estamos revisando tu empresa". The page updates by itself (about every 15 seconds); you do not need to reload.

Good to know:

- The email you use is the company administrator's login. One administrator per company for now.
- An email can only be used once (upper and lower case count as the same).
- After 10 wrong passwords for one email, sign-in is blocked for 15 minutes.
- The first request after a quiet period can take 30 to 60 seconds (the free hosting sleeps).
- A forgotten password cannot be recovered by email yet: ask the Musk team to reset it (section 7).

## 2. Approval

The Musk team reviews each request. You will see one of these states:

| State     | What it means                     | What you do                                             |
| --------- | --------------------------------- | ------------------------------------------------------- |
| In review | Waiting for the Musk team         | Nothing. The page updates by itself.                    |
| Approved  | The console and the chat are open | Continue with section 3. A one-time notice confirms it. |
| Rejected  | You see the reason                | Fix what it says and press **Pedir revisión**.          |
| Suspended | Access paused; you see the reason | Contact the Musk team. They can reactivate you.         |

When approved, the Musk team sets a **ceiling** for your usage (requests per minute and tokens per month). You can choose lower values, never higher.

## 3. Create an API key

Console, **Keys** section:

1. Type a name (for example `Production`) and press the create button.
2. **Copy the key right away.** It looks like `mk_live_` followed by 32 characters and is shown **once**. Only its last four characters are kept afterwards.
3. Create one key per environment (production, staging) so you can revoke one without touching the other.
4. To stop a key, press **Revocar** next to it.

Rules for keys:

- Keep them on your **server**. Never in a web page, a mobile app or a public repository.
- The Musk team can also issue you a first key when it approves you. You will see it in the same list.

The key works as a Bearer token on the API (section 7). It stops working at once if you revoke it, or if your company is suspended.

## 4. Connect your AI provider

Console, **Tu IA** section. You use your own account with the model provider, so the usage is billed to you.

1. Choose the provider and a model, paste your provider key and save.
2. The key is stored **encrypted** in the database. The console shows only the provider, the model and the last four characters, and never the key again.
3. To change it, paste a new one. To remove it, use the remove button; the stored key is deleted.
4. From your own systems, use the API: `GET /models` lists the providers and models (`?provider=google` filters), `POST /company/byok/test` checks a key before you save it, and `PUT /company/byok` with `{ "provider", "model", "secret" }` and your API key connects it. See [api-reference.md](api-reference.md).

Which provider answers depends on how the conversation was started:

| How the conversation was started                 | Your provider connected             | No provider connected                                                                  |
| ------------------------------------------------ | ----------------------------------- | -------------------------------------------------------------------------------------- |
| **With your API key** (your app)                 | Answers with **your** key and model | The run fails with `LLM_NOT_CONFIGURED`. The platform's key is **never** used.         |
| **In your console chat** (a person on your team) | Answers with **your** key and model | Answers with the platform's own model, so you can try the assistant before connecting. |

Today only **Google** (Gemini) keys can be used to answer. You can save an OpenAI or Anthropic key, but a call that needs it fails with `LLM_NOT_CONFIGURED` ("not supported yet").

## 5. Rules and limits

Console, **Reglas** section.

- Platform rules always apply and cannot be relaxed: your data is never mixed with another company's, no payment data is requested or kept, no medical, legal or financial advice, and the assistant says it is an AI when asked.
- You can **add** restrictions on top: stay on your business topics, never mention prices, offer a handoff to a person, hide personal data, and free text with your own instructions (up to 1000 characters).
- You can lower your limits (requests per minute, tokens per month) up to the ceiling set at approval. A value above the ceiling is capped to it.

> **Not enforced yet.** Rules and limits are saved and kept within the ceiling, but they are not applied to the answers or counted against calls yet. Do not rely on them to restrict the assistant today.

## 6. Try the chat

Open `<console>/` (the chat). It is available once you are approved. Each conversation is saved under your account: you can reopen it later from the left list, rename it and delete it for good.

Your personal look (color, tone, name, theme) is saved in your account too, so it follows you to another device.

## 6b. Skills: let the assistant act in your app

Console, **Skills** section. A skill is one thing your app can do, for example "create a service in SOS". You describe it; when a person asks for it in the chat, the assistant calls **your server** with the data it collected, and tells the person what your server answered.

Register one skill per action:

| Field                  | What to write                                                                                                                                                                    |
| ---------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Name                   | Lower case letters, numbers and `_`, starting with a letter, 2 to 64 characters. It cannot be changed. Example: `crear_servicio`.                                                |
| What it does           | The assistant reads this to decide **when** to use the skill. Write at least three sentences: what it does, when to use it, when not to.                                         |
| Server address         | `https://...`, a public address. Local, private and internal addresses are refused.                                                                                              |
| Data it needs          | The arguments the assistant must collect. Each one has a name, a type and a short description; an optional one may be left out. Musk builds the strict schema from this for you. |
| Maximum response time  | 1 to 30 seconds (default 5).                                                                                                                                                     |
| Can be repeated safely | Only if calling it twice has no double effect. Then a failed call is retried once (same `webhook-id`).                                                                           |

When you create the skill the console shows its **signing secret** (`whsec_...`) **once**. Copy it into your server's configuration. It is stored encrypted and cannot be read again; **Cambiar secreto** issues a new one and the old one stops working at once. You can also switch a skill off (the assistant no longer sees it), edit it (each change to what the assistant sees or calls makes a new version), delete it, and **Probar** it: that sends a signed call with `"mode": "test"` and data you type.

### Example: create a service in SOS

Description: _"Crea un servicio de grúa en SOS. Úsala cuando la persona pida una grúa y ya haya dado la dirección y la placa. No la uses para consultar el estado de un servicio."_

Data: `direccion` (text, required), `placa` (text, required), `notas` (text, optional).

### Register skills from your own systems (API)

Everything the console does with skills is also available with your API key, so you can register and update skills from your deployment pipeline. Same routes, `Authorization: Bearer mk_live_...`:

```bash
curl -X POST "https://<api>/api/v1/skills" \
  -H "Authorization: Bearer $MUSK_KEY" -H "Content-Type: application/json" \
  -d '{
    "slug": "crear_servicio",
    "description": "Crea un servicio de grúa en SOS. Úsala cuando la persona pida una grúa y ya haya dado la dirección y la placa. No la uses para consultar el estado de un servicio.",
    "url": "https://api.tuapp.com/musk/crear-servicio",
    "timeout_ms": 5000,
    "idempotent": false,
    "input_schema": {
      "type": "object", "additionalProperties": false,
      "properties": {
        "direccion": { "type": "string", "description": "Where the vehicle is" },
        "placa": { "type": "string" },
        "notas": { "type": ["string", "null"] }
      },
      "required": ["direccion", "placa", "notas"]
    }
  }'
# -> 201 { "data": { "skill": { ... }, "secret": "whsec_...", "advice": [] } }   (the secret is shown once)
```

Also `GET /skills`, `PATCH /skills/{id}` (change anything, or `{"enabled": false}`), `DELETE /skills/{id}`, `POST /skills/{id}/rotate-secret` and `POST /skills/{id}/test`. The full list and the schema rules are in [frontend-integration.md](frontend-integration.md). Treat the key like a password: anyone who holds it can point your skills at another address.

### What your server receives

An HTTPS `POST` with `Content-Type: application/json` and this body:

```json
{
  "call_id": "call-1",
  "skill": "crear_servicio",
  "version": 1,
  "arguments": { "direccion": "Calle 1 #2-3", "placa": "ABC123", "notas": null },
  "conversation_id": "…",
  "run_id": "…",
  "mode": "live"
}
```

`mode` is `test` for a call made from the console's **Probar** button. Read the body tolerantly (ignore fields you do not know). Answer with a `2xx` and a JSON body: that JSON is what the assistant reads, so put what the person needs to hear in it (`{ "id": "SOS-123", "eta_minutes": 15 }`). Any other answer is reported to the assistant as a failure it can explain.

| Your server answers                 | The assistant is told                                                                     |
| ----------------------------------- | ----------------------------------------------------------------------------------------- |
| `2xx` with JSON                     | That JSON (up to 64 KiB; longer answers are cut and flagged `truncated`).                 |
| `2xx` with plain text               | The text. An empty answer counts as `null`.                                               |
| `4xx`                               | `skill.error.http` with the status and the start of your answer. Not retried.             |
| `3xx`                               | `skill.error.http` (`redirect`). Redirects are never followed.                            |
| `5xx`, no answer, connection failed | `skill.error.http` / `skill.error.timeout`. Retried once only if the skill is repeatable. |

A `4xx` body such as `{"error":"address unknown"}` is useful: the assistant can ask the person to correct the data.

### Verify the signature

Every call is signed with [Standard Webhooks](https://www.standardwebhooks.com): headers `webhook-id`, `webhook-timestamp` (seconds) and `webhook-signature` (`v1,<base64>`), an HMAC-SHA256 with your `whsec_` secret over `"<webhook-id>.<webhook-timestamp>.<raw body>"`. **Verify it on the raw body before doing anything**, and reject a timestamp older than five minutes. `webhook-id` stays the same on a retry: use it to avoid creating the service twice.

```js
import { createHmac, timingSafeEqual } from "node:crypto";

// secret: the whsec_... value shown when you created the skill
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

### Limits you should know about

- **No approval step yet.** The assistant runs a skill as soon as it decides to, without asking the person. Validate everything on your server and avoid actions that cannot be undone. Human approval before a sensitive skill is the next planned step.
- The body carries no end-user identity yet, so your server cannot tell which of your customers is chatting.
- A new secret replaces the old one immediately (no overlap period).
- Your rules and limits (section 5) are still not applied to the answers.
- Calls leave the platform through one safe client: HTTPS only, the address is resolved and checked on **every** call, the connection goes to the checked address and redirects are not followed. A private or internal address is refused at call time even if it was accepted at registration.

## 7. Call the API from your app

Your server talks to the API with the key from section 3. The API address is `https://<api>/api/v1` (`<api>` is the backend's address; the Musk team gives it to you).

```bash
export API=https://<api>/api/v1
export KEY=mk_live_...           # your key, kept on your server

# 1. Open a conversation. Keep the id: the assistant remembers the whole conversation by it.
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

Other routes you can use with your key: `POST /runs/<run_id>/cancel`, `PATCH /conversations/<id>` (title) and `DELETE /conversations/<id>` (permanent). The event stream and the message format are described in [frontend-integration.md](frontend-integration.md) sections 3 to 5.

What to expect:

- **Your data is yours.** A key only reaches the conversations opened with your company's keys. Another company's conversation id answers `404`.
- **Console routes are closed to keys.** Sign-in, users, companies, keys and settings answer `404` with an API key.
- **No conversation list.** Keep the ids you create. Listing is a console feature.
- **A failed run is not an HTTP error.** The `POST .../messages` call succeeds; the run ends with `status: "failed"` and an `error`:

| `error.code`               | Meaning                                                  | What to do                                    |
| -------------------------- | -------------------------------------------------------- | --------------------------------------------- |
| `LLM_NOT_CONFIGURED`       | No usable provider connected, or it is not supported yet | Connect a Google key in **Tu IA** (section 4) |
| `LLM_KEY_INVALID`          | Your provider rejected your key                          | Replace the key in **Tu IA**                  |
| `LLM_QUOTA_EXCEEDED`       | Your provider says you ran out of quota                  | Check your plan with the provider             |
| `LLM_PROVIDER_UNAVAILABLE` | The provider could not be reached                        | Retry later                                   |
| `RUN_LIMIT_EXCEEDED`       | The run hit a safety limit                               | Shorten the request                           |

HTTP errors on the calls themselves:

| Status | When                                                                                      |
| ------ | ----------------------------------------------------------------------------------------- |
| `401`  | The key is missing, wrong, revoked, or your company is not active (suspended or pending). |
| `404`  | The conversation or run does not exist **for your company**.                              |
| `422`  | The message is empty or longer than 8000 characters.                                      |

## 8. For the Musk team

In the admin panel:

- **Empresas**: review a new request, approve it (set the ceiling; optionally issue a first key, shown once), reject it with a reason the company will see, suspend or reactivate.
- **Usuarios**: see every account, create team accounts, reset anyone's password (give the new one to the person through a secure channel), turn an account on or off. Turning one off works immediately.
- **Keys**: issue or revoke a key for any approved company.
- **Actividad**: the log of every one of these actions.
- Anyone can change their own password with the key icon in the header.

## Quick answers

| Question                                    | Answer                                                                                                                                                                                          |
| ------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| I registered and see "in review" for long   | The Musk team has not reviewed it yet. Ask them; the page updates on its own once they decide.                                                                                                  |
| "Ese correo ya tiene una cuenta"            | The email is already registered. Sign in, or ask the Musk team to reset the password.                                                                                                           |
| "Correo o contraseña incorrectos"           | Wrong email or password, **or** the account was turned off. The message is the same on purpose.                                                                                                 |
| "Demasiados intentos"                       | Too many wrong passwords. Wait 15 minutes.                                                                                                                                                      |
| I lost my API key                           | It cannot be shown again. Revoke it and create a new one.                                                                                                                                       |
| The assistant never calls my skill          | Is it **Activa**? Does the description say when to use it? Use **Probar** to check the address, the signature and your answer. A key with no connected AI provider fails before any skill runs. |
| Can several people from my company sign in? | Not yet: one administrator account per company.                                                                                                                                                 |
| Where is my data?                           | In the platform's database: account, settings, conversations, keys (hash only) and your provider key (encrypted). Nothing is kept in the browser except the sign-in cookie.                     |

## Technical reference

The HTTP routes behind the console are in [frontend-integration.md](frontend-integration.md).
