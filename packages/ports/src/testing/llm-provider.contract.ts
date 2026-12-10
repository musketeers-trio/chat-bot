import { describe, expect, it } from "vitest";

import type { LlmProvider, LlmRequest, LlmStreamPart } from "../llm";

export interface LlmProviderHarness {
  readonly provider: LlmProvider;
  /** A request that makes the provider answer with plain text. */
  readonly textRequest: LlmRequest;
  /** A request that makes the provider call a tool. Omit when the provider cannot be scripted. */
  readonly toolRequest?: LlmRequest;
}

async function collect(stream: AsyncIterable<LlmStreamPart>): Promise<LlmStreamPart[]> {
  const parts: LlmStreamPart[] = [];
  for await (const part of stream) parts.push(part);
  return parts;
}

/** Every `LlmProvider`, real or fake, must pass this suite. */
export function llmProviderContract(name: string, create: () => LlmProviderHarness): void {
  describe(`LlmProvider contract: ${name}`, () => {
    it("ends the stream with exactly one terminal part", async () => {
      const { provider, textRequest } = create();
      const parts = await collect(provider.stream(textRequest));
      const terminals = parts.filter((p) => p.type === "finish" || p.type === "error");
      expect(terminals).toHaveLength(1);
      expect(parts.at(-1)).toBe(terminals[0]);
    });

    it("streams text deltas and finishes with a reason and usage", async () => {
      const { provider, textRequest } = create();
      const parts = await collect(provider.stream(textRequest));
      expect(parts.some((p) => p.type === "text_delta" && p.text.length > 0)).toBe(true);
      const finish = parts.at(-1);
      expect(finish?.type).toBe("finish");
      if (finish?.type === "finish") {
        expect(finish.reason).toBe("stop");
        expect(finish.usage.inputTokens).toBeGreaterThanOrEqual(0);
        expect(finish.usage.outputTokens).toBeGreaterThanOrEqual(0);
      }
    });

    it("reports complete tool calls with unique ids and finishes with tool_calls", async () => {
      const { provider, toolRequest } = create();
      if (toolRequest === undefined) return;
      const parts = await collect(provider.stream(toolRequest));
      const calls = parts.filter((p) => p.type === "tool_call");
      expect(calls.length).toBeGreaterThan(0);
      expect(new Set(calls.map((c) => c.callId)).size).toBe(calls.length);
      for (const call of calls) expect(call.name.length).toBeGreaterThan(0);
      const finish = parts.at(-1);
      expect(finish?.type === "finish" && finish.reason).toBe("tool_calls");
    });

    it("declares positive capabilities for a model", () => {
      const { provider, textRequest } = create();
      const caps = provider.capabilities(textRequest.model);
      expect(caps.contextWindowTokens).toBeGreaterThan(0);
      expect(caps.maxOutputTokens).toBeGreaterThan(0);
    });
  });
}
