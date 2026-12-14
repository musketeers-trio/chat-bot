/**
 * A worker as its own OS process, so a test can really kill it. Run with tsx:
 *   crash-worker.ts crash   <dataDir> <tenantFile>   applies the tool's effect, then hangs
 *   crash-worker.ts recover <dataDir> <tenantFile>   a replacement worker settles the run
 *
 * The database (PGlite on disk) and the tenant's side (a JSON file) both outlive the process.
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";

import { PGlite } from "@electric-sql/pglite";
import { asRunId, asTenantId } from "@chatbot/domain";
import type { SkillCall, SkillExecutor, SkillOutcome } from "@chatbot/ports";

import { recoverRun } from "../runtime/recover";
import { createChildAgent } from "../runtime/child-agent";
import { AGENT_STORE_SQL } from "../storage/schema";
import { pglitePool } from "./pglite-pool";
import { ScriptedLlm, toolThenAnswer } from "./scripted-llm";

interface TenantFile {
  effects: SkillCall[];
  outcomes: Record<string, SkillOutcome>;
  invocations: number;
}

class FileTenant implements SkillExecutor {
  constructor(
    private readonly file: string,
    private readonly hangAfterEffect: boolean,
  ) {}

  private load(): TenantFile {
    return existsSync(this.file)
      ? (JSON.parse(readFileSync(this.file, "utf8")) as TenantFile)
      : { effects: [], outcomes: {}, invocations: 0 };
  }

  async execute(call: SkillCall): Promise<SkillOutcome> {
    const state = this.load();
    state.invocations += 1;
    const stored = state.outcomes[call.idempotencyKey];
    if (stored !== undefined) {
      writeFileSync(this.file, JSON.stringify(state));
      return stored;
    }
    const outcome: SkillOutcome = { ok: true, data: { created: "Plomería" } };
    state.outcomes[call.idempotencyKey] = outcome;
    state.effects.push(call);
    writeFileSync(this.file, JSON.stringify(state));
    if (this.hangAfterEffect) {
      console.log("EFFECT_APPLIED");
      await new Promise<never>(() => undefined);
    }
    return outcome;
  }
}

const [mode, dataDir, tenantFile] = process.argv.slice(2);
if (mode === undefined || dataDir === undefined || tenantFile === undefined) {
  throw new Error("usage: crash-worker.ts crash|recover <dataDir> <tenantFile>");
}

const db = new PGlite(dataDir);
if (mode === "crash") await db.exec(AGENT_STORE_SQL);

const llm = new ScriptedLlm(
  mode === "crash" ? "worker-1" : "worker-2",
  toolThenAnswer("crm__create_service", { name: "Plomería" }, "Servicio creado"),
);
const { agent, bridge } = await createChildAgent({
  tenantId: asTenantId("11111111-1111-4111-8111-111111111111"),
  userId: "user-1",
  conversationId: "22222222-2222-4222-8222-222222222222",
  runId: asRunId("33333333-3333-4333-8333-333333333333"),
  llm,
  model: "model-1",
  skills: new FileTenant(tenantFile, mode === "crash"),
  definitions: [
    {
      name: "crm__create_service",
      description: "Creates a service",
      inputSchema: { type: "object", properties: { name: { type: "string" } } },
    },
  ],
  pool: pglitePool(db),
});

if (mode === "crash") {
  await agent.invoke("crea el servicio Plomería");
} else {
  const result = await recoverRun(agent, bridge);
  const text = result?.lastMessage.content
    .map((b) => (b.type === "textBlock" ? b.text : ""))
    .join("");
  console.log(`RECOVERED ${JSON.stringify({ text, modelCalls: llm.requests.length })}`);
  await db.close();
}
