import { PGlite } from "@electric-sql/pglite";
import { describe, expect, it } from "vitest";

import { AGENT_STORE_SQL } from "../storage/schema";
import { pglitePool } from "../testing/pglite-pool";
import { answers, ScriptedLlm } from "../testing/scripted-llm";
import { TenantSide } from "../testing/tenant-side";
import { createChildAgent } from "./child-agent";
import { CONV_1, RUN_1, TENANT_A } from "@chatbot/ports/testing";

const worker = (pool: ReturnType<typeof pglitePool>, llm: ScriptedLlm) =>
  createChildAgent({
    tenantId: TENANT_A,
    userId: "user-1",
    conversationId: CONV_1,
    runId: RUN_1,
    llm,
    model: "model-1",
    skills: new TenantSide(),
    definitions: [],
    pool,
  });

describe("two workers on one conversation (item 2)", () => {
  it("CHARACTERIZATION: the SDK saves whole snapshots, so two overlapping runs lose one of the turns", async () => {
    const db = new PGlite();
    await db.exec(AGENT_STORE_SQL);
    const pool = pglitePool(db);

    // Both start from the same empty session, as two workers taking two jobs would.
    const one = await worker(pool, new ScriptedLlm("w1", answers("respuesta uno")));
    const two = await worker(pool, new ScriptedLlm("w2", answers("respuesta dos")));
    await Promise.all([one.agent.invoke("primera pregunta"), two.agent.invoke("segunda pregunta")]);

    const after = await worker(pool, new ScriptedLlm("w3", answers("x")));
    const asked = after.agent.messages
      .filter((m) => m.role === "user")
      .flatMap((m) => m.content.flatMap((b) => (b.type === "textBlock" ? [b.text] : [])));

    // Two questions were asked and answered; the stored conversation keeps only one of them.
    expect(asked).toHaveLength(1);
  });

  it("run one after the other, nothing is lost", async () => {
    const db = new PGlite();
    await db.exec(AGENT_STORE_SQL);
    const pool = pglitePool(db);

    await (await worker(pool, new ScriptedLlm("w1", answers("uno")))).agent.invoke("primera");
    await (await worker(pool, new ScriptedLlm("w2", answers("dos")))).agent.invoke("segunda");

    const after = await worker(pool, new ScriptedLlm("w3", answers("x")));
    expect(after.agent.messages.map((m) => m.role)).toEqual([
      "user",
      "assistant",
      "user",
      "assistant",
    ]);
  });
});
