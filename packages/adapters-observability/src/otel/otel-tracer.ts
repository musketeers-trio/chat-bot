import type { Span, SpanAttributes, SpanKind, Tracer } from "@chatbot/ports";
import {
  SpanStatusCode,
  context,
  trace,
  type Span as OtelSpan,
  type Tracer as ApiTracer,
} from "@opentelemetry/api";

import { toOtelAttributes, toSpanName } from "../semconv/genai";

/** `Tracer` port over the OpenTelemetry API. No OpenTelemetry type crosses the port. */
export class OtelTracer implements Tracer {
  private readonly spans = new WeakMap<Span, OtelSpan>();

  constructor(private readonly tracer: ApiTracer) {}

  startSpan(kind: SpanKind, attributes: SpanAttributes, parent?: Span): Span {
    const parentSpan = parent === undefined ? undefined : this.spans.get(parent);
    const parentContext =
      parentSpan === undefined ? context.active() : trace.setSpan(context.active(), parentSpan);
    const otel = this.tracer.startSpan(
      toSpanName(kind, attributes),
      { attributes: toOtelAttributes(kind, attributes) },
      parentContext,
    );
    const span: Span = {
      traceId: otel.spanContext().traceId,
      setAttributes: (more) => {
        otel.setAttributes(toOtelAttributes(kind, more));
      },
      end: (status) => {
        otel.setStatus({ code: status === "ok" ? SpanStatusCode.OK : SpanStatusCode.ERROR });
        otel.end();
      },
    };
    this.spans.set(span, otel);
    return span;
  }
}

/** Tracer for processes with no collector configured: spans are created and dropped. */
export const createNoopTracer = (name: string): Tracer => new OtelTracer(trace.getTracer(name));
