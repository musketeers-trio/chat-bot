import { asCallId } from "@chatbot/domain";
import type { LlmProvider, LlmStreamPart, ModelCapabilities } from "@chatbot/ports";
import { RUN_1, TENANT_A } from "@chatbot/ports/testing";
import { Agent } from "@strands-agents/sdk";
import { InMemoryStorage } from "@strands-agents/sdk/storage";
import { describe, expect, it } from "vitest";

import { SkillBridge } from "../skills/skill-bridge";
import { TenantSide } from "../testing/tenant-side";
import { LlmProviderModel } from "./llm-provider-model";

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Streams one word every 20 ms for a second, and says when its consumer let go of the stream. */
class SlowLlm implements LlmProvider {
  readonly id = "slow";
  sent = 0;
  closed = false;
  capabilities(): ModelCapabilities {
    return { contextWindowTokens: 1000, maxOutputTokens: 100, parallelToolCalls: false };
  }
  stream(): AsyncIterable<LlmStreamPart> {
    // eslint-disable-next-line @typescript-eslint/no-this-alias
    const self = this;
    return (async function* () {
      try {
        for (let i = 0; i < 50; i += 1) {
          await sleep(20);
          self.sent += 1;
          yield { type: "text_delta", text: "palabra " };
        }
        yield {
          type: "finish",
          reason: "stop",
          usage: { inputTokens: 1, outputTokens: 50, cachedInputTokens: 0, reasoningTokens: 0 },
        };
      } finally {
        self.closed = true;
      }
    })();
  }
}

describe("cancelling a run (item 3)", () => {
  it("stops the model's stream: the provider is released long before it would have finished", async () => {
    const llm = new SlowLlm();
    const agent = new Agent({
      model: new LlmProviderModel({ provider: llm, model: "m" }),
      printer: false,
    });

    const running = agent.invoke("cuéntame algo largo");
    await sleep(100);
    agent.cancel();
    const result = await running;

    expect(result.stopReason).toBe("cancelled");
    await sleep(60); // the provider notices between two chunks
    expect(llm.closed).toBe(true);
    expect(llm.sent).toBeLessThan(20);
  });

  it("does not interrupt a tool already running: the effect still lands, then the run stops", async () => {
    const tenant = new TenantSide();
    const slowExecutor = {
      execute: async (call: Parameters<TenantSide["execute"]>[0]) => {
        await sleep(300);
        return tenant.execute(call);
      },
    };
    const bridge = new SkillBridge({
      tenantId: TENANT_A,
      runId: RUN_1,
      executor: slowExecutor,
      definitions: [
        {
          name: "crm__create_service",
          description: "x",
          inputSchema: { type: "object", properties: { name: { type: "string" } } },
        },
      ],
      intents: new InMemoryStorage(),
    });
    const calls: LlmStreamPart[] = [
      {
        type: "tool_call",
        callId: asCallId("call-1"),
        name: "crm__create_service",
        arguments: { name: "Plomería" },
      },
      {
        type: "finish",
        reason: "tool_calls",
        usage: { inputTokens: 1, outputTokens: 1, cachedInputTokens: 0, reasoningTokens: 0 },
      },
    ];
    const llm: LlmProvider = {
      id: "one-call",
      capabilities: () => ({
        contextWindowTokens: 1000,
        maxOutputTokens: 100,
        parallelToolCalls: false,
      }),
      stream: () =>
        (async function* () {
          await Promise.resolve();
          yield* calls;
        })(),
    };
    const agent = new Agent({
      model: new LlmProviderModel({ provider: llm, model: "m" }),
      tools: bridge.tools,
      printer: false,
    });

    const running = agent.invoke("crea el servicio");
    await sleep(100); // the tool is in flight
    agent.cancel();
    const result = await running;

    expect(result.stopReason).toBe("cancelled");
    expect(tenant.effects).toHaveLength(1);
  });
});
