import type { ToolDefinition } from "@chatbot/domain";
import { RUN_1, TENANT_A } from "@chatbot/ports/testing";
import { Agent, SessionManager } from "@strands-agents/sdk";
import { InMemoryStorage } from "@strands-agents/sdk/storage";
import { describe, expect, it } from "vitest";

import { LlmProviderModel } from "../model/llm-provider-model";
import { recoverRun } from "../runtime/recover";
import { ScriptedLlm, toolThenAnswer } from "../testing/scripted-llm";
import { TenantSide } from "../testing/tenant-side";
import { SkillBridge } from "./skill-bridge";

const DEFINITIONS: readonly ToolDefinition[] = [
  {
    name: "crm__create_service",
    description: "Creates a service in the company's CRM",
    inputSchema: {
      type: "object",
      properties: { name: { type: "string" } },
      required: ["name"],
    },
  },
];

// The SDK only accepts lowercase letters, digits, hyphens and underscores in a session id.
const SESSION = "tenant-a_user-1_conversation-1";
const PROMPT = "crea el servicio Plomería";
const script = () => toolThenAnswer("crm__create_service", { name: "Plomería" }, "Servicio creado");

interface World {
  /** The conversation the SDK keeps (messages, state). */
  readonly sessions: InMemoryStorage;
  /** The calls we write down before running them. */
  readonly intents: InMemoryStorage;
  readonly tenant: TenantSide;
}

async function worker(world: World, llm: ScriptedLlm) {
  const bridge = new SkillBridge({
    tenantId: TENANT_A,
    runId: RUN_1,
    executor: world.tenant,
    definitions: DEFINITIONS,
    intents: world.intents,
  });
  const agent = new Agent({
    id: "child",
    model: new LlmProviderModel({ provider: llm, model: "model-1" }),
    tools: bridge.tools,
    sessionManager: new SessionManager({
      sessionId: SESSION,
      storage: world.sessions,
      saveLatestOn: "message",
    }),
    printer: false,
  });
  await agent.initialize();
  return { agent, bridge };
}

/** The first worker applies the effect and dies before it hears the answer. */
async function crashMidTool(): Promise<World> {
  const world: World = {
    sessions: new InMemoryStorage(),
    intents: new InMemoryStorage(),
    tenant: new TenantSide(),
  };
  world.tenant.hangAfterEffect = true;
  const first = await worker(world, new ScriptedLlm("worker-1", script()));
  // Abandoned on purpose: nobody will ever read this promise. It is what a killed process is.
  first.agent.invoke(PROMPT).catch(() => undefined);
  await world.tenant.reached;
  return world;
}

describe("a worker that dies after a tool's effect (S5)", () => {
  it("SDK behavior: the stored session ends at the user's message, the tool call is not in it", async () => {
    const world = await crashMidTool();
    expect(world.tenant.effects).toHaveLength(1);

    const second = await worker(world, new ScriptedLlm("worker-2", script()));

    expect(second.agent.messages.map((m) => m.role)).toEqual(["user"]);
  });

  it("NOT MET by the SDK alone: replaying the turn asks the model again, it issues a new call id, and the effect happens twice", async () => {
    const world = await crashMidTool();
    const llm = new ScriptedLlm("worker-2", script());
    const second = await worker(world, llm);

    await second.agent.invoke(PROMPT);

    expect(world.tenant.effects).toHaveLength(2);
    const keys = world.tenant.effects.map((e) => e.idempotencyKey);
    expect(new Set(keys).size).toBe(2);
  });

  it("met with an intent log: the replacement worker settles the call by its original key and continues", async () => {
    const world = await crashMidTool();
    const llm = new ScriptedLlm("worker-2", script());
    const second = await worker(world, llm);

    const result = await recoverRun(second.agent, second.bridge);

    expect(result?.lastMessage.content.map((b) => b.type)).toContain("textBlock");
    // One effect: the second call was answered from the tenant's stored outcome.
    expect(world.tenant.effects).toHaveLength(1);
    expect(world.tenant.invocations).toBe(2);
    // The model was asked once, and the conversation it saw was coherent: call, then result.
    expect(llm.requests).toHaveLength(1);
    expect(llm.requests[0]?.messages.map((m) => m.role)).toEqual(["user", "assistant", "tool"]);
  });

  it("recovers nothing when the run left no call pending", async () => {
    const world: World = {
      sessions: new InMemoryStorage(),
      intents: new InMemoryStorage(),
      tenant: new TenantSide(),
    };
    const first = await worker(world, new ScriptedLlm("worker-1", script()));
    await first.agent.invoke(PROMPT);
    const second = await worker(world, new ScriptedLlm("worker-2", script()));

    expect(await recoverRun(second.agent, second.bridge)).toBeUndefined();
    expect(world.tenant.effects).toHaveLength(1);
  });
});
