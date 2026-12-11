# Connecting a company: from sign-up to first conversation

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

| Question                                    | Answer                                                                                                                                                                      |
| ------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| I registered and see "in review" for long   | The Musk team has not reviewed it yet. Ask them; the page updates on its own once they decide.                                                                              |
| "Ese correo ya tiene una cuenta"            | The email is already registered. Sign in, or ask the Musk team to reset the password.                                                                                       |
| "Correo o contraseña incorrectos"           | Wrong email or password, **or** the account was turned off. The message is the same on purpose.                                                                             |
| "Demasiados intentos"                       | Too many wrong passwords. Wait 15 minutes.                                                                                                                                  |
| I lost my API key                           | It cannot be shown again. Revoke it and create a new one.                                                                                                                   |
| Can several people from my company sign in? | Not yet: one administrator account per company.                                                                                                                             |
| Where is my data?                           | In the platform's database: account, settings, conversations, keys (hash only) and your provider key (encrypted). Nothing is kept in the browser except the sign-in cookie. |

## Technical reference

The HTTP routes behind the console are in [frontend-integration.md](frontend-integration.md).
