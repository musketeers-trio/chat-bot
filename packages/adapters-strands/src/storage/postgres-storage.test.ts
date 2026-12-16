import { PGlite } from "@electric-sql/pglite";
import { Agent, SessionManager } from "@strands-agents/sdk";
import type { Storage } from "@strands-agents/sdk/storage";
import { describe, expect, it } from "vitest";

import { LlmProviderModel } from "../model/llm-provider-model";
import { answers, ScriptedLlm } from "../testing/scripted-llm";
import { pglitePool } from "../testing/pglite-pool";
import { AGENT_STORE_SQL } from "./schema";
import { PostgresStorage, type Actor } from "./postgres-storage";

const A = "tenant-a";
const B = "tenant-b";
const user = (id: string): Actor => ({ kind: "user", id });
const company: Actor = { kind: "company" };

async function database() {
  const db = new PGlite();
  await db.exec(AGENT_STORE_SQL);
  const pool = pglitePool(db);
  const storage = (tenantId: string, actor: Actor, space: "own" | "company" = "own") =>
    new PostgresStorage(pool, { tenantId, actor, space });
  return { db, pool, storage };
}

const bytes = (text: string) => new TextEncoder().encode(text);
async function textAt(storage: Storage, key: string): Promise<string | null> {
  const data = await storage.read(key);
  return data === null ? null : new TextDecoder().decode(data);
}

describe("row-level security on PGlite (S7)", () => {
  it("enforces policies for a non-owner role: other tenants' rows are invisible, an unset tenant sees nothing", async () => {
    const { db } = await database();
    await db.exec(
      `INSERT INTO agent_kv (tenant_id, owner, key, data) VALUES
        ('tenant-a', 'user:1', 'k', '\\x01'), ('tenant-b', 'user:1', 'k', '\\x02')`,
    );
    const asApp = (tenant: string | null) =>
      db.transaction(async (tx) => {
        await tx.query("SET LOCAL ROLE chatbot_app");
        if (tenant !== null) {
          await tx.query(
            "SELECT set_config('app.tenant_id', $1, true), set_config('app.actor', 'user:1', true)",
            [tenant],
          );
        }
        return (await tx.query<{ tenant_id: string }>("SELECT tenant_id FROM agent_kv")).rows;
      });

    expect(await asApp("tenant-a")).toEqual([{ tenant_id: "tenant-a" }]);
    expect(await asApp(null)).toEqual([]);
    // Without the role switch the superuser sees both rows, so the filtering above is RLS.
    expect((await db.query("SELECT 1 FROM agent_kv")).rows).toHaveLength(2);
  });
});

describe("PostgresStorage", () => {
  it("writes, reads, lists by prefix in order and deletes", async () => {
    const { storage } = await database();
    const store = storage(A, user("u1"));

    await store.write("memory/b", bytes("second"));
    await store.write("memory/a", bytes("first"));
    await store.write("other/x", bytes("x"));
    await store.write("memory/a", bytes("first, updated"));

    expect(await textAt(store, "memory/a")).toBe("first, updated");
    expect(await store.list("memory/")).toEqual(["memory/a", "memory/b"]);
    await store.delete("memory/a");
    expect(await store.read("memory/a")).toBeNull();
    await store.delete("memory/a");
  });

  it("does not treat % or _ in a prefix as wildcards", async () => {
    const { storage } = await database();
    const store = storage(A, user("u1"));
    await store.write("a_b/x", bytes("1"));
    await store.write("axb/x", bytes("2"));

    expect(await store.list("a_b/")).toEqual(["a_b/x"]);
  });

  it("keeps tenants apart: the same key in another tenant is a different, invisible row", async () => {
    const { storage } = await database();
    await storage(A, user("u1")).write("k", bytes("tenant a"));

    expect(await storage(B, user("u1")).read("k")).toBeNull();
    expect(await storage(B, user("u1")).list("")).toEqual([]);
  });

  it("keeps users of one tenant apart: user 2 neither reads nor overwrites user 1's key", async () => {
    const { storage } = await database();
    await storage(A, user("u1")).write("memory/likes", bytes("coffee"));

    expect(await storage(A, user("u2")).read("memory/likes")).toBeNull();
    await storage(A, user("u2")).write("memory/likes", bytes("tea"));
    expect(await textAt(storage(A, user("u1")), "memory/likes")).toBe("coffee");
    expect(await textAt(storage(A, user("u2")), "memory/likes")).toBe("tea");
  });

  it("cannot be impersonated by an end-user id that looks like the company", async () => {
    const { storage } = await database();
    await storage(A, company, "company").write("state/plan", bytes("premium"));

    // A tenant could register a user whose id is literally "company".
    const sneaky = storage(A, user("company"), "company");
    await expect(sneaky.write("state/plan", bytes("free"))).rejects.toThrow();
    expect(await textAt(storage(A, company, "company"), "state/plan")).toBe("premium");
  });

  it("lets the company write its shared space and every user of it read, but never write (S3, S4)", async () => {
    const { storage } = await database();
    await storage(A, company, "company").write("state/plan", bytes("premium"));

    expect(await textAt(storage(A, user("u1"), "company"), "state/plan")).toBe("premium");
    expect(await textAt(storage(A, user("u2"), "company"), "state/plan")).toBe("premium");
    await expect(
      storage(A, user("u1"), "company").write("state/plan", bytes("free")),
    ).rejects.toThrow();
    await expect(storage(A, user("u1"), "company").delete("state/plan")).resolves.toBeUndefined();
    // The delete above matched no row the user may touch: the state is still there.
    expect(await textAt(storage(A, user("u1"), "company"), "state/plan")).toBe("premium");
    // Another tenant's users do not see it.
    expect(await storage(B, user("u1"), "company").read("state/plan")).toBeNull();
  });
});

describe("a Strands agent session on PostgresStorage (S2)", () => {
  const agentOn = async (storage: Storage, llm: ScriptedLlm) => {
    const agent = new Agent({
      id: "child",
      model: new LlmProviderModel({ provider: llm, model: "model-1" }),
      sessionManager: new SessionManager({ sessionId: "conversation-1", storage }),
      printer: false,
    });
    await agent.initialize();
    return agent;
  };

  it("survives a new agent instance, and another user with the same session id starts empty", async () => {
    const { storage } = await database();
    const first = await agentOn(storage(A, user("u1")), new ScriptedLlm("w1", answers("Hola")));
    await first.invoke("buenas");

    const restored = await agentOn(storage(A, user("u1")), new ScriptedLlm("w2", answers("x")));
    const stranger = await agentOn(storage(A, user("u2")), new ScriptedLlm("w3", answers("x")));
    const otherTenant = await agentOn(storage(B, user("u1")), new ScriptedLlm("w4", answers("x")));

    expect(restored.messages.map((m) => m.role)).toEqual(["user", "assistant"]);
    expect(stranger.messages).toEqual([]);
    expect(otherTenant.messages).toEqual([]);
  });
});
