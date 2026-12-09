# @chatbot/sdk

The TypeScript SDK that tenants install: a typed API client, skill helpers, webhook verification and SSE streaming.

|                 |                                                      |
| --------------- | ---------------------------------------------------- |
| **Layer**       | Public product surface                               |
| **Built in**    | F5                                                   |
| **May import**  | `@chatbot/contracts` only. Never platform internals. |
| **Imported by** | Tenants (published), examples, `apps/*` tests        |

## Structure

```
src/
  client/     typed REST client
  skills/     defineSkill and a request handler
  webhooks/   signature verification
  streaming/  SSE reader with resume
```

## How to implement

1. **Client.** Generated from or driven by `contracts`. **Signs every request with HMAC** (ADR 0009); the secret never travels. Automatic `Idempotency-Key` on POSTs, retries with backoff on 429 and 5xx, error classes exposing `code`, `message`, `details` and `meta.request_id`. Use web-standard `fetch`; keep dependencies minimal.
2. **Skills.** `defineSkill({ name, description, input: zodSchema, handler })`. A handler on web-standard `Request` and `Response` that verifies the signature, validates input and replies in the contract shape. Thin adapters for Express and Fastify. The description is what the model reads: the docs must teach how to write good ones (3-4 sentences, when to use it, when not to).
3. **Webhooks.** `verifyWebhook(headers, body, secret)` with a 5-minute tolerance and support for two secrets during rotation. Evaluate the official `standardwebhooks` package before writing our own.
4. **Streaming.** An SSE reader that resumes with `Last-Event-ID`, and a `cancel` helper. Closing the connection does not stop generation.
5. **Publishing.** The package is internal ("just-in-time") during development. Publishing to npm needs a real build (ESM and types). Decide the public name first (ADR 0002 open question).

## Rules

- Zero dependency on `domain`, `application` or adapters (`pnpm deps:check` enforces it).
- Works in Node and browsers.

## Done when (F5)

- A developer outside the team integrates a store with two skills using only the docs and this SDK, without asking questions.
