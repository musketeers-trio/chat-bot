# packages/adapters-llm/src/openai

> **Built in:** F2

OpenAI through the tenant's own key.

## What to build

- Map canonical items to `function_call` / `function_call_output` joined by `call_id`.
- Send reasoning items back with tool results.
- Strict mode: every property listed in `required` and `additionalProperties: false`.
- Custom base URL (OpenAI-compatible endpoints, decision 7) goes only through `EgressHttpClient`.

## Rules

- Do not use `previous_response_id` or OpenAI-held conversations. State lives in our item log.

Package guide: [../../README.md](../../README.md)
