import { PGlite } from "@electric-sql/pglite";
import { CONV_1, RUN_1, TENANT_A, TENANT_B, uuidFor } from "@chatbot/ports/testing";
import { describe, expect, it } from "vitest";

import { CompanyAdmin } from "../company/company-admin";
import { AGENT_STORE_SQL } from "../storage/schema";
import { pglitePool } from "../testing/pglite-pool";
import { answers, ScriptedLlm, toolThenAnswer } from "../testing/scripted-llm";
import { TenantSide } from "../testing/tenant-side";
import { createChildAgent } from "./child-agent";

async function world() {
  const db = new PGlite();
  await db.exec(AGENT_STORE_SQL);
  return { db, pool: pglitePool(db), tenant: new TenantSide() };
}
type World = Awaited<ReturnType<typeof world>>;

const child = (
  w: World,
  llm: ScriptedLlm,
  options: { tenant?: typeof TENANT_A; user?: string; conversation?: string } = {},
) =>
  createChildAgent({
    tenantId: options.tenant ?? TENANT_A,
    userId: options.user ?? "user-1",
    conversationId: options.conversation ?? CONV_1,
    runId: RUN_1,
    llm,
    model: "model-1",
    skills: w.tenant,
    definitions: [],
    pool: w.pool,
  });

/** What the model last read: the content of the final tool message it was sent. */
const lastToolContent = (llm: ScriptedLlm): string => {
  const message = llm.requests.at(-1)?.messages.at(-1);
  return message?.role === "tool" ? message.content : "";
};

describe("the company context: global state (S3, S4)", () => {
  it("is written by the company, read by every user's agent through a tool, and by nobody outside the company", async () => {
    const w = await world();
    await new CompanyAdmin(w.pool, TENANT_A).setState("plan", { name: "premium", seats: 5 });
    const ask = toolThenAnswer("company_state", { key: "plan" }, "listo");

    const one = new ScriptedLlm("p1", ask);
    const two = new ScriptedLlm("p2", ask);
    const outsider = new ScriptedLlm("p3", ask);
    await (await child(w, one)).agent.invoke("¿qué plan tenemos?");
    await (await child(w, two, { user: "user-2" })).agent.invoke("¿qué plan tenemos?");
    await (await child(w, outsider, { tenant: TENANT_B })).agent.invoke("¿qué plan tenemos?");

    expect(lastToolContent(one)).toContain("premium");
    expect(lastToolContent(two)).toContain("premium");
    expect(lastToolContent(outsider)).not.toContain("premium");
  });

  it("reaches the model as a tool result, never in the system prompt (hard rule 4)", async () => {
    const w = await world();
    await new CompanyAdmin(w.pool, TENANT_A).setState("plan", { name: "premium" });
    const llm = new ScriptedLlm("p1", toolThenAnswer("company_state", { key: "plan" }, "listo"));

    await (await child(w, llm)).agent.invoke("¿qué plan tenemos?");

    for (const request of llm.requests) expect(request.system).not.toContain("premium");
    expect(
      llm.requests[1]?.messages.some((m) => m.role === "tool" && m.content.includes("premium")),
    ).toBe(true);
  });

  it("gives the model no way to change it: the tools offered only read the company's data", async () => {
    const w = await world();
    const llm = new ScriptedLlm("p1", answers("hola"));

    await (await child(w, llm)).agent.invoke("hola");

    expect(llm.requests[0]?.tools.map((t) => t.name).sort()).toEqual([
      "add_memory",
      "company_state",
      "search_memory",
    ]);
  });
});

describe("memory of one user (S2, S7)", () => {
  it("keeps what a user told the agent for later conversations, and another user never finds it", async () => {
    const w = await world();
    const saves = new ScriptedLlm(
      "p1",
      toolThenAnswer("add_memory", { entries: ["Prefiere el café sin azúcar"] }, "anotado"),
    );
    await (await child(w, saves)).agent.invoke("recuerda que tomo el café sin azúcar");

    const later = new ScriptedLlm("p2", toolThenAnswer("search_memory", { query: "café" }, "ok"));
    await (
      await child(w, later, { conversation: uuidFor("conversation-2") })
    ).agent.invoke("¿cómo tomo el café?");
    const stranger = new ScriptedLlm(
      "p3",
      toolThenAnswer("search_memory", { query: "café" }, "ok"),
    );
    await (
      await child(w, stranger, { user: "user-2", conversation: uuidFor("conversation-2") })
    ).agent.invoke("¿cómo toma el café mi compañero?");

    expect(lastToolContent(later)).toContain("sin azúcar");
    expect(lastToolContent(stranger)).not.toContain("sin azúcar");
    const rows = await w.db.query<{ owner: string }>(
      "SELECT DISTINCT owner FROM agent_kv WHERE key LIKE 'memory/user_memory/%'",
    );
    expect(rows.rows).toEqual([{ owner: "user:user-1" }]);
  });
});

describe("the company's shared memory (S3, S4)", () => {
  it("is written by the company, found by every user's search, and cannot be written through the agent", async () => {
    const w = await world();
    await new CompanyAdmin(w.pool, TENANT_A).addMemory("El horario de atención es de 8 a 5");
    const before = await w.db.query("SELECT 1 FROM agent_kv WHERE owner = 'company'");

    const reads = new ScriptedLlm(
      "p1",
      toolThenAnswer("search_memory", { query: "horario" }, "ok"),
    );
    await (await child(w, reads)).agent.invoke("¿a qué hora atienden?");
    const writes = new ScriptedLlm(
      "p2",
      toolThenAnswer(
        "add_memory",
        { entries: ["El horario es de 1 a 2"], stores: ["company_memory"] },
        "ok",
      ),
    );
    await (await child(w, writes, { user: "user-2" })).agent.invoke("cambia el horario");

    expect(lastToolContent(reads)).toContain("de 8 a 5");
    const after = await w.db.query("SELECT 1 FROM agent_kv WHERE owner = 'company'");
    expect(after.rows).toHaveLength(before.rows.length);
    const poisoned = await w.db.query(
      "SELECT 1 FROM agent_kv WHERE convert_from(data, 'UTF8') LIKE '%de 1 a 2%' AND owner = 'company'",
    );
    expect(poisoned.rows).toHaveLength(0);
  });
});

describe("the model provider belongs to the run, not to the session (S8)", () => {
  it("lets the company rotate its key between runs: the next run uses the new provider and nothing of it is stored", async () => {
    const w = await world();
    const oldKey = new ScriptedLlm("provider-old-key", answers("uno"));
    const newKey = new ScriptedLlm("provider-new-key", answers("dos"));

    await (await child(w, oldKey)).agent.invoke("primera");
    await (await child(w, newKey)).agent.invoke("segunda");

    expect(oldKey.requests).toHaveLength(1);
    expect(newKey.requests).toHaveLength(1);
    // The session came back: the new provider saw the whole conversation so far.
    expect(newKey.requests[0]?.messages.map((m) => m.role)).toEqual(["user", "assistant", "user"]);
    const stored = await w.db.query<{ text: string }>(
      "SELECT convert_from(data, 'UTF8') AS text FROM agent_kv",
    );
    for (const row of stored.rows) {
      expect(row.text).not.toContain("provider-old-key");
      expect(row.text).not.toContain("provider-new-key");
    }
  });
});
