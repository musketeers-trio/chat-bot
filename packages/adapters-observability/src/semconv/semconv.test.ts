import { asBotVersionId, asConversationId, asRunId, asTenantId } from "@chatbot/domain";
import type { SpanAttributes } from "@chatbot/ports";
import { describe, expect, it } from "vitest";

import { toOtelAttributes, toSpanName } from "./genai";

const attrs: SpanAttributes = {
  tenantId: asTenantId("tenant-1"),
  conversationId: asConversationId("conv-real-1"),
  runId: asRunId("run-1"),
  botVersionId: asBotVersionId("bot-v3"),
};

describe("GenAI semantic-convention mapping (the single file that knows the names)", () => {
  it("uses the real conversation id for gen_ai.conversation.id", () => {
    expect(toOtelAttributes("invoke_agent", attrs)["gen_ai.conversation.id"]).toBe("conv-real-1");
  });

  it("sets the operation name for each of the three span kinds", () => {
    expect(toOtelAttributes("invoke_agent", attrs)["gen_ai.operation.name"]).toBe("invoke_agent");
    expect(toOtelAttributes("chat", attrs)["gen_ai.operation.name"]).toBe("chat");
    expect(toOtelAttributes("execute_tool", attrs)["gen_ai.operation.name"]).toBe("execute_tool");
  });

  it("adds our own attributes where the spec has none: tenant, run and bot version", () => {
    const out = toOtelAttributes("invoke_agent", attrs);
    expect(out["tenant.id"]).toBe("tenant-1");
    expect(out["run.id"]).toBe("run-1");
    expect(out["bot.version_id"]).toBe("bot-v3");
  });

  it("maps model, provider, tool and usage when present", () => {
    const chat = toOtelAttributes("chat", {
      ...attrs,
      model: "m1",
      provider: "fake",
      stepIndex: 2,
      usage: { inputTokens: 10, outputTokens: 4, cachedInputTokens: 0, reasoningTokens: 0 },
    });
    expect(chat).toMatchObject({
      "gen_ai.request.model": "m1",
      "gen_ai.provider.name": "fake",
      "gen_ai.usage.input_tokens": 10,
      "gen_ai.usage.output_tokens": 4,
      "step.index": 2,
    });
    const tool = toOtelAttributes("execute_tool", {
      ...attrs,
      toolName: "crm__lookup",
      callId: "c1" as never,
    });
    expect(tool).toMatchObject({ "gen_ai.tool.name": "crm__lookup", "gen_ai.tool.call.id": "c1" });
  });

  it("never emits content attributes (prompts, tool arguments)", () => {
    const keys = Object.keys(toOtelAttributes("chat", { ...attrs, model: "m" }));
    expect(keys.some((k) => /prompt|content|arguments|message/.test(k))).toBe(false);
  });

  it("names spans by operation and subject", () => {
    expect(toSpanName("invoke_agent", attrs)).toBe("invoke_agent bot-v3");
    expect(toSpanName("chat", { ...attrs, model: "m1" })).toBe("chat m1");
    expect(toSpanName("execute_tool", { ...attrs, toolName: "crm__lookup" })).toBe(
      "execute_tool crm__lookup",
    );
  });
});
