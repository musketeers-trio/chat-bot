# 0005. Provider-independent item log

- **Status:** Proposed
- **Date:** 2026-12-09

## Context

Tenants bring their own provider keys, so one conversation may run against OpenAI today and Anthropic tomorrow. Providers shape tool calling differently:

- OpenAI uses separate `function_call` and `function_call_output` items joined by `call_id`, and reasoning items must be sent back with tool results.
- Anthropic puts `tool_use` and `tool_result` blocks inside assistant and user messages. The result must come first and right after the call, or the request fails with 400.
- Forced tool choice returns 400 on Claude Opus 5.5 and Sonnet 5.5.

## Decision

The platform owns the message format: an append-only **item log** with the types `user_message`, `assistant_message`, `tool_call`, `tool_result`, `reasoning` (opaque) and `system_event`. Assistant output is a list of typed parts. Provider adapters map items to and from provider shapes. Provider-held state (`previous_response_id`, OpenAI Conversations) is never used.

## Consequences

- Every adapter has a mapping layer with provider fixtures as tests.
- A per-model capability matrix rejects unsupported bot configurations when the bot is configured, not at run time.
- Reasoning items are stored opaquely and replayed to the same provider that produced them.
