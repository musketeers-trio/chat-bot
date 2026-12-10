import { asTenantId, ZERO_USAGE } from "@chatbot/domain";
import { describe, expect, it } from "vitest";

import { OtelMeter, type MeterLike } from "./otel-meter";

function fakeOtelMeter() {
  const calls: {
    instrument: string;
    kind: "counter" | "histogram";
    value: number;
    attributes: unknown;
  }[] = [];
  const meter: MeterLike = {
    createCounter: (name) => ({
      add: (value, attributes) =>
        void calls.push({ instrument: name, kind: "counter", value, attributes }),
    }),
    createHistogram: (name) => ({
      record: (value, attributes) =>
        void calls.push({ instrument: name, kind: "histogram", value, attributes }),
    }),
  };
  return { calls, meter };
}
const tenantId = asTenantId("t1");

describe("OtelMeter", () => {
  it("records tokens by type, labelled by tenant and model", () => {
    const { calls, meter } = fakeOtelMeter();
    new OtelMeter(meter).record({
      type: "tokens",
      tenantId,
      model: "m1",
      usage: { ...ZERO_USAGE, inputTokens: 10, outputTokens: 4 },
    });
    expect(calls).toContainEqual({
      instrument: "gen_ai.client.token.usage",
      kind: "counter",
      value: 10,
      attributes: { "tenant.id": "t1", "gen_ai.request.model": "m1", "gen_ai.token.type": "input" },
    });
    expect(
      calls.some(
        (c) =>
          (c.attributes as Record<string, string>)["gen_ai.token.type"] === "output" &&
          c.value === 4,
      ),
    ).toBe(true);
  });

  it("records run outcomes, latencies and tool errors", () => {
    const { calls, meter } = fakeOtelMeter();
    const m = new OtelMeter(meter);
    m.record({ type: "run.outcome", tenantId, outcome: "failed" });
    m.record({ type: "step.latency", tenantId, ms: 12 });
    m.record({ type: "tool.latency", tenantId, tool: "a__b", ms: 7 });
    m.record({ type: "tool.error", tenantId, tool: "a__b", code: "skill.error.http" });
    expect(calls.map((c) => c.instrument)).toEqual([
      "chatbot.run.outcome",
      "chatbot.step.duration",
      "chatbot.tool.duration",
      "chatbot.tool.errors",
    ]);
  });
});
