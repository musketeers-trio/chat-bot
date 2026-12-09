# @chatbot/adapters-observability

Tracing, metrics and logging behind the `Tracer`, `Meter` and `Logger` ports.

|                 |                                                                                           |
| --------------- | ----------------------------------------------------------------------------------------- |
| **Layer**       | Adapter                                                                                   |
| **Built in**    | F1 (otel, semconv, logging), F2 (redaction, cost attributes), F9 (content-capture policy) |
| **May import**  | `@chatbot/domain`, `@chatbot/ports`, OpenTelemetry packages, `pino`                       |
| **Imported by** | `apps/*`                                                                                  |

## Structure

```
src/
  otel/     SDK bootstrap, span helpers
  semconv/  the single file that maps our events to OTel GenAI attribute names
  logging/  pino logger and redaction
```

## How to implement

1. **Bootstrap** the OpenTelemetry SDK so apps import it before anything else. Export OTLP to the collector (`OTEL_EXPORTER_OTLP_ENDPOINT`).
2. **Spans:** `invoke_agent`, `chat`, `execute_tool`. Use the real conversation id for `gen_ai.conversation.id` (the spec forbids invented UUIDs).
3. **One mapping file.** The OTel GenAI semantic conventions are still in Development status as of late 2026 (moved to their own repo, semconv v1.42.0). Keep every attribute name in `semconv/` so a rename is a one-file change.
4. **Add what the spec lacks:** `tenant.id`, cost, `pricing.version`. The spec has no cost or tenant fields.
5. **Content capture is opt-in per tenant.** Use the `_ref` pattern: content in tenant storage, only a reference on the span. The collector also drops content attributes as defense in depth.
6. **Logging.** pino with redaction paths for signing secrets, LLM keys, `authorization` headers, webhook secrets and end-user claims. Always attach tenant, conversation, run and trace ids.
7. **Metrics:** tokens by type, latency per step and per tool, run outcome counts, per tenant.

## Rules

- No OpenTelemetry type may leak through the ports.
- Never log or trace a secret. Redaction is tested, not assumed.

## Testing

Run a full conversation with every secret type present and assert zero matches for key patterns across all logs and exported spans. Assert each run produces one complete trace.

## Done when (F1)

- Every run produces a trace with `invoke_agent`, `chat` and `execute_tool` spans, viewable in Jaeger at http://localhost:16686.
