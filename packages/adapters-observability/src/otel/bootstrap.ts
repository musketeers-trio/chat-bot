import { OTLPTraceExporter } from "@opentelemetry/exporter-trace-otlp-http";
import { resourceFromAttributes } from "@opentelemetry/resources";
import { BatchSpanProcessor, TracerProvider } from "@opentelemetry/sdk-trace";

import { OtelTracer } from "./otel-tracer";

export interface TelemetryOptions {
  readonly serviceName: string;
  /** Collector base URL, e.g. http://localhost:4318. Spans go to `<endpoint>/v1/traces`. */
  readonly otlpEndpoint: string;
}

export interface Telemetry {
  readonly tracer: OtelTracer;
  /** Flushes pending spans. Call during graceful shutdown. */
  shutdown(): Promise<void>;
}

/**
 * Starts tracing for a process. Apps call this before anything else so every later span is
 * exported. Config comes from the app's validated config, never from `process.env` here.
 */
export function startTelemetry(options: TelemetryOptions): Telemetry {
  const provider = new TracerProvider({
    resource: resourceFromAttributes({ "service.name": options.serviceName }),
    spanProcessors: [
      new BatchSpanProcessor({
        exporter: new OTLPTraceExporter({
          url: `${options.otlpEndpoint.replace(/\/$/, "")}/v1/traces`,
        }),
      }),
    ],
  });
  return {
    tracer: new OtelTracer(provider.getTracer(options.serviceName)),
    shutdown: () => provider.shutdown(),
  };
}
