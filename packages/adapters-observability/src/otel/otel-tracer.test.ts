import { asConversationId, asRunId, asTenantId } from "@chatbot/domain";
import type { SpanAttributes } from "@chatbot/ports";
import { trace } from "@opentelemetry/api";
import {
  InMemorySpanExporter,
  SimpleSpanProcessor,
  TracerProvider,
} from "@opentelemetry/sdk-trace";
import { describe, expect, it } from "vitest";

import { OtelTracer } from "./otel-tracer";

const attrs: SpanAttributes = {
  tenantId: asTenantId("t1"),
  conversationId: asConversationId("conv-1"),
  runId: asRunId("run-1"),
};

function setup() {
  const exporter = new InMemorySpanExporter();
  const provider = new TracerProvider({ spanProcessors: [new SimpleSpanProcessor({ exporter })] });
  return { exporter, tracer: new OtelTracer(provider.getTracer("test")) };
}

describe("OtelTracer", () => {
  it("exports one trace with invoke_agent, chat and execute_tool, children under the root", () => {
    const { exporter, tracer } = setup();
    const root = tracer.startSpan("invoke_agent", attrs);
    const chat = tracer.startSpan("chat", { ...attrs, model: "m" }, root);
    chat.end("ok");
    const tool = tracer.startSpan("execute_tool", { ...attrs, toolName: "a__b" }, root);
    tool.end("ok");
    root.end("ok");

    const spans = exporter.getFinishedSpans();
    expect(spans).toHaveLength(3);
    expect(new Set(spans.map((s) => s.spanContext().traceId)).size).toBe(1);
    const rootSpan = spans.find((s) => s.attributes["gen_ai.operation.name"] === "invoke_agent");
    for (const s of spans.filter((x) => x !== rootSpan)) {
      expect(s.parentSpanContext?.spanId).toBe(rootSpan?.spanContext().spanId);
    }
    expect(rootSpan?.attributes["gen_ai.conversation.id"]).toBe("conv-1");
    expect(root.traceId).toBe(rootSpan?.spanContext().traceId);
  });

  it("marks failed spans with an error status and applies late attributes", () => {
    const { exporter, tracer } = setup();
    const span = tracer.startSpan("chat", attrs);
    span.setAttributes({ errorCode: "LLM_KEY_INVALID" });
    span.end("error");
    const [done] = exporter.getFinishedSpans();
    expect(done?.status.code).toBe(2);
    expect(done?.attributes["error.type"]).toBe("LLM_KEY_INVALID");
  });

  it("is usable with the global no-op tracer", () => {
    const tracer = new OtelTracer(trace.getTracer("noop"));
    const span = tracer.startSpan("invoke_agent", attrs);
    span.end("ok");
    expect(typeof span.traceId).toBe("string");
  });
});
