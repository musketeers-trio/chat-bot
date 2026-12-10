import type {
  LogFields,
  Logger,
  MetricEvent,
  Meter,
  Span,
  SpanAttributes,
  SpanKind,
  Tracer,
} from "../observability";

export interface RecordedSpan {
  readonly kind: SpanKind;
  readonly traceId: string;
  readonly parentKind: SpanKind | undefined;
  attributes: SpanAttributes;
  status: "ok" | "error" | "open";
}

export class RecordingTracer implements Tracer {
  readonly spans: RecordedSpan[] = [];
  private traces = 0;

  startSpan(kind: SpanKind, attributes: SpanAttributes, parent?: Span): Span {
    const parentRecord =
      parent === undefined
        ? undefined
        : this.spans.find((s) => s.traceId === parent.traceId && recordOf.get(parent) === s);
    if (parent === undefined) this.traces += 1;
    const traceId = parent?.traceId ?? `trace-${String(this.traces)}`;
    const record: RecordedSpan = {
      kind,
      traceId,
      parentKind: parentRecord?.kind,
      attributes,
      status: "open",
    };
    this.spans.push(record);
    const span: Span = {
      traceId,
      setAttributes: (more) => {
        record.attributes = { ...record.attributes, ...more };
      },
      end: (status) => {
        record.status = status;
      },
    };
    recordOf.set(span, record);
    return span;
  }

  ofKind(kind: SpanKind): RecordedSpan[] {
    return this.spans.filter((s) => s.kind === kind);
  }
}

const recordOf = new WeakMap<Span, RecordedSpan>();

export class RecordingMeter implements Meter {
  readonly events: MetricEvent[] = [];

  record(event: MetricEvent): void {
    this.events.push(event);
  }
}

export interface RecordedLine {
  readonly level: "debug" | "info" | "warn" | "error";
  readonly message: string;
  readonly fields: LogFields;
}

export class RecordingLogger implements Logger {
  constructor(
    readonly lines: RecordedLine[] = [],
    private readonly bindings: LogFields = {},
  ) {}

  debug(message: string, fields?: LogFields): void {
    this.add("debug", message, fields);
  }
  info(message: string, fields?: LogFields): void {
    this.add("info", message, fields);
  }
  warn(message: string, fields?: LogFields): void {
    this.add("warn", message, fields);
  }
  error(message: string, fields?: LogFields): void {
    this.add("error", message, fields);
  }
  child(bindings: LogFields): Logger {
    return new RecordingLogger(this.lines, { ...this.bindings, ...bindings });
  }

  private add(level: RecordedLine["level"], message: string, fields?: LogFields): void {
    this.lines.push({ level, message, fields: { ...this.bindings, ...fields } });
  }
}
