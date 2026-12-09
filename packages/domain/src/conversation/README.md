# packages/domain/src/conversation

> **Built in:** F1 (items), F6 (handoff state)

The conversation and its provider-independent message log.

## What to build

- `Conversation` aggregate: id, tenant, end-user reference, `botVersionId`, status.
- `Item` union: `user_message`, `assistant_message`, `tool_call`, `tool_result`, `reasoning` (opaque, must be returned to the provider as-is), `system_event`.
- Assistant output is a list of typed parts (text, card, options), not a string, so channels can degrade it later (F10).
- F6: handoff status `bot | human | resolved | snoozed` and the transitions between them.

## Rules

- The item log is OUR format. Never store provider-native objects, and never rely on provider-held state (`previous_response_id`, OpenAI Conversations).
- Items are append-only. Corrections are new items.
- Cross-check the model against the OpenAI shape (`function_call` and `function_call_output` joined by `call_id`) and the Anthropic shape (`tool_result` first, right after `tool_use`).

Package guide: [../../README.md](../../README.md)
