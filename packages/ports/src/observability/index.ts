import type { BotVersionId, CallId, ConversationId, RunId, TenantId, Usage } from "@chatbot/domain";

export type SpanKind = "invoke_agent" | "chat" | "execute_tool";

/** Our own vocabulary. `adapters-observability/semconv` maps it to OpenTelemetry names. */
export interface SpanAttributes {
  readonly tenantId: TenantId;
  readonly conversationId: ConversationId;
  readonly runId: RunId;
  readonly botVersionId?: BotVersionId;
  readonly stepIndex?: number;
  readonly model?: string;
  readonly provider?: string;
  readonly toolName?: string;
  readonly callId?: CallId;
  readonly usage?: Usage;
  readonly outcome?: string;
  readonly errorCode?: string;
}

export interface Span {
  /** Opaque id shared by every span of one run's trace. */
  readonly traceId: string;
  setAttributes(attributes: Partial<SpanAttributes>): void;
  end(status: "ok" | "error"): void;
}

export interface Tracer {
  startSpan(kind: SpanKind, attributes: SpanAttributes, parent?: Span): Span;
}

export type MetricEvent =
  | {
      readonly type: "tokens";
      readonly tenantId: TenantId;
      readonly usage: Usage;
      readonly model: string;
    }
  | { readonly type: "step.latency"; readonly tenantId: TenantId; readonly ms: number }
  | {
      readonly type: "tool.latency";
      readonly tenantId: TenantId;
      readonly tool: string;
      readonly ms: number;
    }
  | {
      readonly type: "tool.error";
      readonly tenantId: TenantId;
      readonly tool: string;
      readonly code: string;
    }
  | {
      readonly type: "run.outcome";
      readonly tenantId: TenantId;
      readonly outcome: "completed" | "failed" | "cancelled" | "requires_action";
    };

export interface Meter {
  record(event: MetricEvent): void;
}

export type LogFields = Readonly<Record<string, unknown>>;

export interface Logger {
  debug(message: string, fields?: LogFields): void;
  info(message: string, fields?: LogFields): void;
  warn(message: string, fields?: LogFields): void;
  error(message: string, fields?: LogFields): void;
  /** Adds bindings (tenant, conversation, run, trace ids) to every later line. */
  child(bindings: LogFields): Logger;
}
