# packages/ports/src/observability

> **Built in:** F1

Tracing, logging and metrics without naming a vendor.

## What to build

- `Tracer` with `invokeAgent`, `chat`, `executeTool` span helpers.
- `Meter` for token and latency metrics. `Logger` with structured fields.

## Rules

- No OpenTelemetry types in the port. The semantic-convention mapping lives in the adapter (the GenAI conventions are still in Development status).

Package guide: [../../README.md](../../README.md)
