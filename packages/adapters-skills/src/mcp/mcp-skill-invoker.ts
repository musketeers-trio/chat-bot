import { isJsonObject, type JsonObject, type JsonValue, type ToolError } from "@chatbot/domain";
import type {
  Clock,
  SkillInvocation,
  SkillInvocationResult,
  SkillInvoker,
  SkillOutcome,
} from "@chatbot/ports";

import type { McpFailure, McpHttpClient } from "./mcp-http-client";

/** Vendor prefix for the call's ids in `_meta` (`io.modelcontextprotocol` and `mcp` are reserved). */
const META = "chatbot.platform/";
const MAX_DATA_CHARS = 65_536;
const EXCERPT_CHARS = 500;

export interface McpSkillInvokerDeps {
  readonly client: McpHttpClient;
  readonly clock: Clock;
  readonly sleep?: (ms: number) => Promise<void>;
}

/**
 * Runs an `mcp` skill: one `tools/call` on the company's server, answered as a `SkillOutcome`.
 * Like the HTTP invoker, every failure of the company's side is returned as a named error the
 * model reads; nothing here throws for a bad server.
 */
export class McpSkillInvoker implements SkillInvoker {
  constructor(private readonly deps: McpSkillInvokerDeps) {}

  async invoke(call: SkillInvocation): Promise<SkillInvocationResult> {
    const started = this.deps.clock.now();
    const done = (outcome: SkillOutcome, excerpt?: string, status?: number) => ({
      outcome,
      ...(status === undefined ? {} : { status }),
      durationMs: Math.max(0, this.deps.clock.now() - started),
      ...(excerpt === undefined ? {} : { excerpt }),
    });
    if (call.mcp === undefined) {
      return done(fail("skill.error.http", `The skill "${call.slug}" has no MCP tool`, {}));
    }

    const exchange = await this.deps.client.callTool(
      {
        url: call.url,
        ...(call.bearerToken === undefined ? {} : { bearerToken: call.bearerToken }),
        timeoutMs: call.timeoutMs,
        ...(call.mcp.protocolVersion === undefined
          ? {}
          : { protocolVersion: call.mcp.protocolVersion }),
        tool: call.mcp.tool,
        arguments: withoutNulls(call.arguments),
        meta: {
          [`${META}call_id`]: call.callId,
          [`${META}idempotency_key`]: call.messageId,
          [`${META}mode`]: call.mode,
          ...(call.runId === undefined ? {} : { [`${META}run_id`]: call.runId }),
          ...(call.conversationId === undefined
            ? {}
            : { [`${META}conversation_id`]: call.conversationId }),
          ...(call.endUserId === undefined ? {} : { [`${META}end_user_id`]: call.endUserId }),
        },
      },
      call.idempotent,
    );
    if (!exchange.ok) return done(failureOutcome(call, exchange.failure));

    const { result } = exchange;
    const excerpt = JSON.stringify(result).slice(0, EXCERPT_CHARS);
    if (result["resultType"] === "input_required") {
      return done(
        fail(
          "skill.error.input_required",
          `The tool "${call.slug}" asked for more information from the person, which is not supported yet. Tell the person this action cannot be completed here.`,
          {},
        ),
        excerpt,
      );
    }
    if (result["isError"] === true) {
      return done(
        fail(
          "skill.error.tool",
          `The tool "${call.slug}" reported an error: ${textOf(result).slice(0, EXCERPT_CHARS) || "no details"}`,
          { reason: "tool_error" },
        ),
        excerpt,
      );
    }
    return done({ ok: true, data: capped(dataOf(result)) }, excerpt);
  }
}

/**
 * The strict schema writes an optional argument as nullable, and the model sends `null` for it.
 * An MCP server expects such an argument left out, so nulls in objects are dropped.
 */
function withoutNulls(value: JsonObject): JsonObject {
  const out: Record<string, JsonValue> = {};
  for (const [key, item] of Object.entries(value)) {
    if (item === null) continue;
    out[key] = isJsonObject(item) ? withoutNulls(item) : item;
  }
  return out;
}

/** Structured content when the server gave it, otherwise the text blocks joined. */
function dataOf(result: JsonObject): JsonValue {
  const structured = result["structuredContent"];
  if (structured !== undefined) return structured;
  const content = result["content"];
  if (!Array.isArray(content)) return null;
  const texts = textBlocks(content);
  if (texts.length === content.length) return texts.join("\n");
  // Images and audio are not passed to the model as raw data: it gets what kind they were.
  return content.map((block) =>
    isJsonObject(block) && block["type"] === "text"
      ? block
      : { type: isJsonObject(block) ? (block["type"] ?? "unknown") : "unknown", omitted: true },
  );
}

const textBlocks = (content: readonly JsonValue[]): string[] =>
  content.flatMap((b) =>
    isJsonObject(b) && b["type"] === "text" && typeof b["text"] === "string" ? [b["text"]] : [],
  );

const textOf = (result: JsonObject): string => {
  const content = result["content"];
  return Array.isArray(content) ? textBlocks(content).join("\n") : "";
};

function capped(data: JsonValue): JsonValue {
  const text = typeof data === "string" ? data : JSON.stringify(data);
  if (text.length <= MAX_DATA_CHARS) return data;
  return { truncated: true, text: text.slice(0, MAX_DATA_CHARS) };
}

function failureOutcome(call: SkillInvocation, failure: McpFailure): SkillOutcome {
  switch (failure.type) {
    case "egress":
      if (failure.result.kind === "blocked") {
        return fail(
          "skill.error.blocked",
          "The skill's address is not allowed, so it was not called",
          { reason: "blocked" },
        );
      }
      if (failure.result.kind === "timeout") {
        return fail(
          "skill.error.timeout",
          `The skill "${call.slug}" did not answer within ${String(Math.round(call.timeoutMs / 1000))} seconds`,
          { timeoutMs: call.timeoutMs },
        );
      }
      return fail("skill.error.http", `The skill "${call.slug}" could not be reached`, {
        reason: "network",
      });
    case "http":
      if (failure.status === 403) {
        return fail(
          "skill.error.forbidden",
          `The company's system refused "${call.slug}" (HTTP 403): the action is not allowed. Tell the person they do not have access to it, and do not call it again.`,
          { reason: "forbidden", status: failure.status },
        );
      }
      return fail(
        "skill.error.http",
        `The skill "${call.slug}" failed (HTTP ${String(failure.status)})`,
        { reason: failure.status >= 500 ? "server_error" : "client_error", status: failure.status },
      );
    case "rpc":
      return fail(
        "skill.error.http",
        `The skill "${call.slug}" returned an error: ${failure.message || String(failure.code)}`,
        { reason: "rpc_error", code: failure.code },
      );
    case "bad_response":
      return fail("skill.error.http", `The skill "${call.slug}" gave an answer that is not valid`, {
        reason: "bad_response",
      });
  }
}

function fail(code: string, message: string, details: JsonObject): SkillOutcome {
  const error: ToolError = { code, message, details };
  return { ok: false, error };
}
