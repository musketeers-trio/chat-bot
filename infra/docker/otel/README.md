# infra/docker/otel

OpenTelemetry Collector configuration for local development.

```
apps  --OTLP-->  otel-collector  -->  Jaeger (traces UI: http://localhost:16686)
                                 \->  debug exporter (container logs)
```

Apps export to `http://localhost:4318` (HTTP) or `localhost:4317` (gRPC); set `OTEL_EXPORTER_OTLP_ENDPOINT` in `.env`.

## What `collector.yaml` does

- Receives OTLP traces, metrics and logs.
- `memory_limiter` and `batch` processors.
- **`attributes/drop-content`** deletes prompt and completion content (`gen_ai.input.messages`, `gen_ai.output.messages`, `gen_ai.system_instructions`) and `authorization` headers. Content capture is opt-in per tenant and uses the `_ref` pattern, so content should never arrive here. This is defense in depth.
- Traces go to Jaeger; metrics and logs go to the debug exporter only.

## Notes

- Attribute names under `gen_ai.*` follow the OpenTelemetry GenAI conventions, which are still in Development status. If they are renamed, update `packages/adapters-observability/src/semconv` and this list together.
- Not validated against a running collector yet (Docker is not installed where this was scaffolded). If the collector refuses to start, run `docker compose logs otel-collector`.
