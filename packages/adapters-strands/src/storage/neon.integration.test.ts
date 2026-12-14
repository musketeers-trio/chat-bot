/**
 * Runs against a real Postgres (Neon) and only when both URLs are in the environment:
 *   NEON_OWNER_URL  a direct connection as the owner, used to create and drop the table
 *   NEON_APP_URL    the pooled connection as `chatbot_app` (no BYPASSRLS), what the app would use
 * It never reads a URL from a file. Use a throwaway branch: the test drops and recreates `agent_kv`.
 */
import { CONV_1, RUN_1, TENANT_A } from "@chatbot/ports/testing";
import { Agent, SessionManager } from "@strands-agents/sdk";
import { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { LlmProviderModel } from "../model/llm-provider-model";
import { createChildAgent } from "../runtime/child-agent";
import { pgPool } from "../testing/pg-pool";
import { answers, ScriptedLlm } from "../testing/scripted-llm";
import { TenantSide } from "../testing/tenant-side";
import { PostgresStorage, type Actor } from "./postgres-storage";
import { AGENT_STORE_SQL } from "./schema";

const OWNER_URL = process.env["NEON_OWNER_URL"];
const APP_URL = process.env["NEON_APP_URL"];
const enabled = OWNER_URL !== undefined && APP_URL !== undefined;

const user = (id: string): Actor => ({ kind: "user", id });
const company: Actor = { kind: "company" };
const bytes = (text: string) => new TextEncoder().encode(text);
const read = async (s: PostgresStorage, key: string) => {
  const data = await s.read(key);
  return data === null ? null : new TextDecoder().decode(data);
};

describe.skipIf(!enabled)("on a real Postgres (Neon)", () => {
  let owner: Pool;
  let app: Pool;
  const run = `r${String(Date.now())}`;
  // The connection already is `chatbot_app`, so no role switch inside the transaction.
  const storage = (tenant: string, actor: Actor, space: "own" | "company" = "own") =>
    new PostgresStorage(pgPool(app), { tenantId: `${run}-${tenant}`, actor, space }, { role: undefined });

  beforeAll(async () => {
    owner = new Pool({ connectionString: OWNER_URL, max: 2 });
    app = new Pool({ connectionString: APP_URL, max: 10 });
    await owner.query("DROP TABLE IF EXISTS agent_kv");
    await owner.query(AGENT_STORE_SQL);
  }, 60_000);

  afterAll(async () => {
    await owner.query("DROP TABLE IF EXISTS agent_kv");
    await owner.end();
    await app.end();
  });

  it("connects as a role that cannot bypass row-level security", async () => {
    const { rows } = await app.query<{ current_user: string; rolbypassrls: boolean }>(
      "SELECT current_user, rolbypassrls FROM pg_roles WHERE rolname = current_user",
    );
    expect(rows[0]).toEqual({ current_user: "chatbot_app", rolbypassrls: false });
  });

  it("keeps tenants and users apart, and lets only the company write its shared space", async () => {
    await storage("a", user("u1")).write("k", bytes("a-u1"));
    await storage("a", company, "company").write("state/plan", bytes("premium"));

    expect(await read(storage("b", user("u1")), "k")).toBeNull();
    expect(await read(storage("a", user("u2")), "k")).toBeNull();
    expect(await read(storage("a", user("u2"), "company"), "state/plan")).toBe("premium");
    await expect(storage("a", user("u1"), "company").write("state/plan", bytes("free"))).rejects.toThrow();
    await expect(storage("a", user("company"), "company").write("state/plan", bytes("free"))).rejects.toThrow();
    expect(await read(storage("a", company, "company"), "state/plan")).toBe("premium");
  });

  it("does not leak a tenant between concurrent transactions on the pooler", async () => {
    const tenants = ["t0", "t1", "t2", "t3"];
    await Promise.all(
      Array.from({ length: 40 }, async (_, i) => {
        const tenant = tenants[i % 4] ?? "t0";
        const store = storage(tenant, user("u1"));
        await store.write(`pool/${String(i)}`, bytes(tenant));
        for (const key of await store.list("pool/")) {
          expect(await read(store, key)).toBe(tenant);
        }
      }),
    );
    for (const tenant of tenants) {
      const keys = await storage(tenant, user("u1")).list("pool/");
      expect(keys).toHaveLength(10);
    }
  }, 60_000);

  it("restores a conversation after a new agent is built, with the session in the database", async () => {
    const s = storage("sess", user("u1"));
    const make = async (llm: ScriptedLlm) => {
      const agent = new Agent({
        id: "child",
        model: new LlmProviderModel({ provider: llm, model: "m" }),
        sessionManager: new SessionManager({ sessionId: CONV_1, storage: s }),
        printer: false,
      });
      await agent.initialize();
      return agent;
    };
    await (await make(new ScriptedLlm("w1", answers("hola")))).invoke("buenas");

    const restored = await make(new ScriptedLlm("w2", answers("x")));

    expect(restored.messages.map((m) => m.role)).toEqual(["user", "assistant"]);
  }, 60_000);

  it("CHARACTERIZATION on a real server: two overlapping runs on one conversation still lose a turn", async () => {
    const pool = pgPool(app);
    const build = (llm: ScriptedLlm) =>
      createChildAgent({
        tenantId: TENANT_A,
        userId: `${run}-race`,
        conversationId: CONV_1,
        runId: RUN_1,
        llm,
        model: "m",
        skills: new TenantSide(),
        definitions: [],
        pool,
        // The connection already is the runtime role.
        role: undefined as never,
      });
    const one = await build(new ScriptedLlm("w1", answers("uno")));
    const two = await build(new ScriptedLlm("w2", answers("dos")));
    await Promise.all([one.agent.invoke("primera"), two.agent.invoke("segunda")]);

    const after = await build(new ScriptedLlm("w3", answers("x")));
    const asked = after.agent.messages.filter((m) => m.role === "user");
    expect(asked).toHaveLength(1);
  }, 60_000);
});
