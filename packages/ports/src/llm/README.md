# packages/ports/src/llm

> **Built in:** F1 (interface), F2 (real providers)

The only door to a language model.

## What to build

- `LlmProvider.stream(request, credential)` returning an async iterable of canonical LLM events (text delta, tool-call delta, usage, finish).
- The credential is passed PER CALL. A provider is never constructed with a global key.
- `ModelCapabilities`: forced tool choice, strict schemas, parallel tool calls, context window, Responses-API-only.
- Typed errors: `TenantKeyInvalid`, `TenantQuotaExceeded` (fault: tenant), `ProviderUnavailable`, `PlatformError` (fault: platform).

## Rules

- Types only. No SDK types leak through the port.
- Each method ships a contract test in `../testing` that every adapter must pass.

Package guide: [../../README.md](../../README.md)
