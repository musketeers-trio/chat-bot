import type { SpanAttributes, SpanKind } from "@chatbot/ports";

/**
 * The ONLY place that knows OpenTelemetry GenAI attribute names. The conventions are still in
 * Development status, so a rename must be a change to this one file.
 * Content (prompts, tool arguments) is never mapped: it is off by default and, when a tenant
 * opts in, stored by reference (`_ref`) in a later phase.
 */
export type OtelAttributes = Record<string, string | number>;

export function toSpanName(kind: SpanKind, attributes: Partial<SpanAttributes>): string {
  switch (kind) {
    case "invoke_agent":
      return `invoke_agent ${attributes.botVersionId ?? "agent"}`;
    case "chat":
      return `chat ${attributes.model ?? "model"}`;
    case "execute_tool":
      return `execute_tool ${attributes.toolName ?? "tool"}`;
  }
}

export function toOtelAttributes(
  kind: SpanKind,
  attributes: Partial<SpanAttributes>,
): OtelAttributes {
  const out: OtelAttributes = { "gen_ai.operation.name": kind };
  const set = (key: string, value: string | number | undefined): void => {
    if (value !== undefined) out[key] = value;
  };
  // The real conversation id. The spec forbids inventing one.
  set("gen_ai.conversation.id", attributes.conversationId);
  set("gen_ai.provider.name", attributes.provider);
  set("gen_ai.request.model", attributes.model);
  set("gen_ai.tool.name", attributes.toolName);
  set("gen_ai.tool.call.id", attributes.callId);
  set("gen_ai.usage.input_tokens", attributes.usage?.inputTokens);
  set("gen_ai.usage.output_tokens", attributes.usage?.outputTokens);
  set("error.type", attributes.errorCode);
  // Ours: the conventions define no tenant, run or bot-version fields.
  set("tenant.id", attributes.tenantId);
  set("run.id", attributes.runId);
  set("bot.version_id", attributes.botVersionId);
  set("step.index", attributes.stepIndex);
  set("run.outcome", attributes.outcome);
  return out;
}

/** Metric and instrument names, kept here for the same reason. */
export const METRICS = {
  tokenUsage: "gen_ai.client.token.usage",
  runOutcome: "chatbot.run.outcome",
  stepDuration: "chatbot.step.duration",
  toolDuration: "chatbot.tool.duration",
  toolErrors: "chatbot.tool.errors",
} as const;

export const TOKEN_TYPE_ATTRIBUTE = "gen_ai.token.type";
