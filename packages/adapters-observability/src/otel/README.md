# packages/adapters-observability/src/otel

> **Built in:** F1

OpenTelemetry tracing and metrics.

## What to build

- SDK bootstrap that must be imported before everything else in each app.
- Spans `invoke_agent`, `chat`, `execute_tool`. `gen_ai.conversation.id` is the real conversation id.
- Custom attributes the spec lacks: `tenant.id`, cost and `pricing.version`.

## Rules

- Content capture (prompts, tool args) is opt-in per tenant. Use the `_ref` pattern: content in tenant storage, only a reference on the span.

Package guide: [../../README.md](../../README.md)
