import { Agent, tool } from "@strands-agents/sdk";
import { describe, expect, it } from "vitest";
import { z } from "zod";

import { answers, ScriptedLlm, toolThenAnswer } from "../testing/scripted-llm";
import { LlmProviderError, LlmProviderModel } from "./llm-provider-model";

const textOf = (result: { lastMessage: { content: readonly { type: string }[] } }): string =>
  result.lastMessage.content
    .filter((block): block is { type: "textBlock"; text: string } => block.type === "textBlock")
    .map((block) => block.text)
    .join("");

describe("LlmProviderModel", () => {
  it("streams one answer through our LlmProvider and sends it the system prompt and the model", async () => {
    const llm = new ScriptedLlm("tenant-a", answers("Hola, soy el asistente"));
    const agent = new Agent({
      model: new LlmProviderModel({ provider: llm, model: "model-1" }),
      systemPrompt: "Eres amable",
      printer: false,
    });

    const result = await agent.invoke("hola");

    expect(textOf(result)).toBe("Hola, soy el asistente");
    expect(llm.requests).toHaveLength(1);
    expect(llm.requests[0]?.model).toBe("model-1");
    expect(llm.requests[0]?.system).toBe("Eres amable");
    expect(llm.requests[0]?.messages).toEqual([{ role: "user", text: "hola" }]);
  });

  it("maps a tool call and its result into the provider's own message format", async () => {
    const said: string[] = [];
    const say = tool({
      name: "echo__say",
      description: "Says a word",
      inputSchema: z.object({ text: z.string() }),
      callback: ({ text }) => {
        said.push(text);
        return `said ${text}`;
      },
    });
    const llm = new ScriptedLlm("tenant-a", toolThenAnswer("echo__say", { text: "hi" }, "listo"));
    const agent = new Agent({
      model: new LlmProviderModel({ provider: llm, model: "model-1" }),
      tools: [say],
      printer: false,
    });

    const result = await agent.invoke("di hi");

    expect(textOf(result)).toBe("listo");
    expect(said).toEqual(["hi"]);
    expect(llm.requests[0]?.tools.map((t) => t.name)).toEqual(["echo__say"]);
    const second = llm.requests[1]?.messages ?? [];
    expect(second.map((m) => m.role)).toEqual(["user", "assistant", "tool"]);
    const assistant = second[1];
    const toolMessage = second[2];
    expect(assistant?.role === "assistant" && assistant.toolCalls[0]?.name).toBe("echo__say");
    expect(assistant?.role === "assistant" && assistant.toolCalls[0]?.arguments).toEqual({
      text: "hi",
    });
    expect(toolMessage?.role === "tool" && toolMessage.name).toBe("echo__say");
    expect(toolMessage?.role === "tool" && toolMessage.isError).toBe(false);
    expect(toolMessage?.role === "tool" && toolMessage.content).toContain("said hi");
    // The tool message answers exactly the call the assistant made.
    expect(toolMessage?.role === "tool" && toolMessage.callId).toBe(
      assistant?.role === "assistant" ? assistant.toolCalls[0]?.callId : undefined,
    );
  });

  it("keeps the platform's failure code when the provider fails", async () => {
    const llm = new ScriptedLlm("tenant-a", () => ({
      error: {
        code: "LLM_KEY_INVALID",
        message: "The key was rejected",
        fault: "tenant",
      },
    }));
    const agent = new Agent({
      model: new LlmProviderModel({ provider: llm, model: "model-1" }),
      printer: false,
    });

    const failure = await agent.invoke("hola").catch((error: unknown) => error);

    // Strands wraps model errors, so the platform error is read from the cause chain.
    const find = (error: unknown): LlmProviderError | undefined => {
      for (let e: unknown = error; e instanceof Error; e = e.cause) {
        if (e instanceof LlmProviderError) return e;
      }
      return undefined;
    };
    expect(find(failure)?.failure.code).toBe("LLM_KEY_INVALID");
  });
});
