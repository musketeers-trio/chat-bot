# @chatbot/adapters-llm

Implementations of `LlmProvider`: the fake for tests, then Anthropic and OpenAI using the tenant's own key.

|                 |                                                                                           |
| --------------- | ----------------------------------------------------------------------------------------- |
| **Layer**       | Adapter                                                                                   |
| **Built in**    | F1 (fake), F2 (Anthropic, OpenAI, capabilities, pricing, mapping), F3 (schema normalizer) |
| **May import**  | `@chatbot/domain`, `@chatbot/ports`, npm SDKs                                             |
| **Imported by** | `apps/*`, `evals` (fake only)                                                             |

## Structure

```
src/
  fake/          deterministic scripted provider        (F1)
  anthropic/     Claude adapter                          (F2)
  openai/        OpenAI adapter                          (F2)
  capabilities/  per-model capability matrix             (F2)
  pricing/       versioned price table                   (F2)
  mapping/       items <-> provider messages, schemas    (F2-F3)
```

## How to implement

1. **Fake first (F1).** A script is a list of turns; each turn yields text, tool calls, an error or a long stream. No network, no randomness. It must pass the same contract suite as the real adapters.
2. **Real adapters (F2).** The credential arrives with each call. Never store it in the adapter or log it. The Vercel AI SDK (`ai`, pin the exact version, 7.1.4 on 2026-12-09) or the official SDKs are an implementation detail behind the port.
3. **Mapping.** Convert the platform item log to each provider's shape:
   - OpenAI: `function_call` and `function_call_output` joined by `call_id`; send reasoning items back; strict schemas need every property in `required` and `additionalProperties: false`.
   - Anthropic: `tool_result` blocks first and immediately after the `tool_use`, otherwise 400.
   - Sanitize tool names to `^[a-zA-Z0-9_-]{1,128}$` and keep a reverse map.
4. **Capabilities.** Record forced tool choice, strict, parallel calls, context window and Responses-API-only. Forced tool choice returns 400 on Claude Opus 5.5 and Sonnet 5.5, so the matrix must reject that combination when a bot is configured.
5. **Errors.** Translate provider errors into the typed port errors: `TenantKeyInvalid` and `TenantQuotaExceeded` are tenant faults, the rest platform faults.
6. **Pricing.** Cost = tokens (input, cache read, output, reasoning) times a versioned table; stamp `pricing.version` on each usage record.

## Rules

- Never fall back to a platform key (ADR 0008).
- Do not rely on provider-held conversation state (`previous_response_id`).
- Custom base URLs (OpenAI-compatible endpoints) go through `EgressHttpClient` only.

## Testing

Each adapter runs the `LlmProvider` contract from `@chatbot/ports/testing`. Provider mappers are table-tested with recorded fixtures. Live-provider tests are opt-in and use a dedicated internal key, never a tenant key.

## Done when (F2)

- Same conversation works on both providers, including a tool call and a tool failure.
- An invalid key produces a typed tenant error and no key appears in any log.
