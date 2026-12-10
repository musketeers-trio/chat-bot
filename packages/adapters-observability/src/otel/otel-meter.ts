import type { Meter, MetricEvent } from "@chatbot/ports";
import { metrics } from "@opentelemetry/api";

import { METRICS, TOKEN_TYPE_ATTRIBUTE } from "../semconv/genai";

type Attributes = Record<string, string | number>;

/** The slice of the OpenTelemetry meter this adapter uses. */
export interface MeterLike {
  createCounter(name: string): { add(value: number, attributes?: Attributes): void };
  createHistogram(name: string): { record(value: number, attributes?: Attributes): void };
}

export class OtelMeter implements Meter {
  private readonly counters = new Map<
    string,
    { add(value: number, attributes?: Attributes): void }
  >();
  private readonly histograms = new Map<
    string,
    { record(value: number, attributes?: Attributes): void }
  >();

  constructor(private readonly meter: MeterLike) {}

  record(event: MetricEvent): void {
    const tenant = { "tenant.id": event.tenantId };
    switch (event.type) {
      case "tokens": {
        const base = { ...tenant, "gen_ai.request.model": event.model };
        this.add(METRICS.tokenUsage, event.usage.inputTokens, {
          ...base,
          [TOKEN_TYPE_ATTRIBUTE]: "input",
        });
        this.add(METRICS.tokenUsage, event.usage.outputTokens, {
          ...base,
          [TOKEN_TYPE_ATTRIBUTE]: "output",
        });
        break;
      }
      case "run.outcome":
        this.add(METRICS.runOutcome, 1, { ...tenant, outcome: event.outcome });
        break;
      case "step.latency":
        this.observe(METRICS.stepDuration, event.ms, tenant);
        break;
      case "tool.latency":
        this.observe(METRICS.toolDuration, event.ms, { ...tenant, tool: event.tool });
        break;
      case "tool.error":
        this.add(METRICS.toolErrors, 1, { ...tenant, tool: event.tool, code: event.code });
        break;
    }
  }

  private add(name: string, value: number, attributes: Attributes): void {
    let counter = this.counters.get(name);
    if (counter === undefined) {
      counter = this.meter.createCounter(name);
      this.counters.set(name, counter);
    }
    counter.add(value, attributes);
  }

  private observe(name: string, value: number, attributes: Attributes): void {
    let histogram = this.histograms.get(name);
    if (histogram === undefined) {
      histogram = this.meter.createHistogram(name);
      this.histograms.set(name, histogram);
    }
    histogram.record(value, attributes);
  }
}

/** A `Meter` backed by the global OpenTelemetry meter provider. */
export const createOtelMeter = (name: string): Meter => new OtelMeter(metrics.getMeter(name));
