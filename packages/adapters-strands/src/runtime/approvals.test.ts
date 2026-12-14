import { PGlite } from "@electric-sql/pglite";
import type { ToolDefinition } from "@chatbot/domain";
import { CONV_1, RUN_1, TENANT_A } from "@chatbot/ports/testing";
import { InterruptResponseContent } from "@strands-agents/sdk";
import { describe, expect, it } from "vitest";

import { AGENT_STORE_SQL } from "../storage/schema";
import { pglitePool } from "../testing/pglite-pool";
import { ScriptedLlm, toolThenAnswer } from "../testing/scripted-llm";
import { TenantSide } from "../testing/tenant-side";
import { argumentsDigest } from "./approvals";
import { createChildAgent } from "./child-agent";

const DEFINITIONS: readonly ToolDefinition[] = [
  {
    name: "crm__create_service",
    description: "Creates a service in the company's CRM",
    inputSchema: { type: "object", properties: { name: { type: "string" } }, required: ["name"] },
    requiresApproval: true,
  },
  {
    name: "crm__list_services",
    description: "Lists the services",
    inputSchema: { type: "object", properties: {} },
  },
];

const script = () => toolThenAnswer("crm__create_service", { name: "Plomería" }, "Servicio creado");
const PROMPT = "crea el servicio Plomería";

async function world() {
  const db = new PGlite();
  await db.exec(AGENT_STORE_SQL);
  return { pool: pglitePool(db), tenant: new TenantSide() };
}
type World = Awaited<ReturnType<typeof world>>;

const child = (w: World, llm: ScriptedLlm, userId = "user-1") =>
  createChildAgent({
    tenantId: TENANT_A,
    userId,
    conversationId: CONV_1,
    runId: RUN_1,
    llm,
    model: "model-1",
    skills: w.tenant,
    definitions: DEFINITIONS,
    pool: w.pool,
  });

/** Starts a run that needs the person's approval and stops there. */
async function pausedRun(w: World) {
  const first = await child(w, new ScriptedLlm("worker-1", script()));
  const result = await first.agent.invoke(PROMPT);
  const interrupt = result.interrupts?.[0];
  if (interrupt === undefined) throw new Error("the run did not pause");
  return { result, interrupt };
}

const answer = (interruptId: string, response: Record<string, unknown>) => [
  new InterruptResponseContent({ interruptId, response: response as never }),
];

describe("a call that needs approval (S6)", () => {
  it("pauses before the effect and says exactly what it is waiting for", async () => {
    const w = await world();

    const { result, interrupt } = await pausedRun(w);

    expect(result.stopReason).toBe("interrupt");
    expect(w.tenant.effects).toHaveLength(0);
    expect(interrupt.name).toBe("approval");
    const reason = interrupt.reason as { tool: string; digest: string; arguments: unknown };
    expect(reason.tool).toBe("crm__create_service");
    expect(reason.arguments).toEqual({ name: "Plomería" });
    expect(reason.digest).toBe(argumentsDigest("crm__create_service", { name: "Plomería" }));
  });

  it("is resumed by a fresh agent built only from the stored session, without asking the model for the call again", async () => {
    const w = await world();
    const { interrupt } = await pausedRun(w);
    const digest = (interrupt.reason as { digest: string }).digest;

    // Nothing is carried over: new agent, new session manager, new model.
    const llm = new ScriptedLlm("worker-2", script());
    const second = await child(w, llm);
    const result = await second.agent.invoke(answer(interrupt.id, { approved: true, digest }));

    expect(result.stopReason).toBe("endTurn");
    expect(w.tenant.effects).toHaveLength(1);
    expect(w.tenant.effects[0]?.arguments).toEqual({ name: "Plomería" });
    // The model was only asked for the final answer, after it saw the tool result.
    expect(llm.requests).toHaveLength(1);
    expect(llm.requests[0]?.messages.at(-1)?.role).toBe("tool");
  });

  it("runs nothing when the person says no, and the model is told why", async () => {
    const w = await world();
    const { interrupt } = await pausedRun(w);

    const llm = new ScriptedLlm("worker-2", script());
    const second = await child(w, llm);
    await second.agent.invoke(answer(interrupt.id, { approved: false }));

    expect(w.tenant.effects).toHaveLength(0);
    const last = llm.requests[0]?.messages.at(-1);
    expect(last?.role === "tool" && last.isError).toBe(true);
  });

  it("runs nothing when the approval was given for different arguments", async () => {
    const w = await world();
    const { interrupt } = await pausedRun(w);
    const other = argumentsDigest("crm__create_service", { name: "Otra cosa" });

    const second = await child(w, new ScriptedLlm("worker-2", script()));
    await second.agent.invoke(answer(interrupt.id, { approved: true, digest: other }));

    expect(w.tenant.effects).toHaveLength(0);
  });

  it("does not let another user of the same company settle someone else's approval (S7)", async () => {
    const w = await world();
    const { interrupt } = await pausedRun(w);
    const digest = (interrupt.reason as { digest: string }).digest;

    // Same conversation id, other user: that agent has no paused run to resume, so the SDK treats
    // the answer as an ordinary turn. The model asks for the call and the intruder gets their own
    // approval to give. Nothing runs, and nothing of user 1's is touched.
    const intruder = await child(w, new ScriptedLlm("worker-x", script()), "user-2");
    const attempt = await intruder.agent.invoke(answer(interrupt.id, { approved: true, digest }));

    expect(w.tenant.effects).toHaveLength(0);
    expect(attempt.stopReason).toBe("interrupt");

    // User 1's approval is still pending and still works.
    const owner = await child(w, new ScriptedLlm("worker-2", script()));
    await owner.agent.invoke(answer(interrupt.id, { approved: true, digest }));
    expect(w.tenant.effects).toHaveLength(1);
  });

  it("does not ask for approval on a call that does not need it", async () => {
    const w = await world();
    const llm = new ScriptedLlm("worker-1", toolThenAnswer("crm__list_services", {}, "Hay 3"));
    const only = await child(w, llm);

    const result = await only.agent.invoke("lista los servicios");

    expect(result.stopReason).toBe("endTurn");
    expect(result.interrupts ?? []).toHaveLength(0);
  });
});
