import { asConversationId, asInstant, type ConversationId } from "@chatbot/domain";
import type { SecretBox } from "@chatbot/ports";
import {
  FakeClock,
  InMemoryPersistence,
  InMemoryRunQueue,
  SequentialIdGenerator,
  TENANT_A,
} from "@chatbot/ports/testing";
import { describe, expect, it } from "vitest";

import { handleMessage } from "./handle-message";
import { startConversation } from "./start-conversation";

const BOT = "00000000-0000-4000-8000-0000000000b1" as never;
const DAY = 24 * 60 * 60 * 1000;

const secrets: SecretBox = {
  // Not real encryption, but the plain text is not readable in the sealed form.
  seal: (plain, aad) => `sealed:${aad}:${Array.from(plain).reverse().join("")}`,
  open: (sealed, aad) => {
    const prefix = `sealed:${aad}:`;
    if (!sealed.startsWith(prefix)) throw new Error("wrong key");
    return Array.from(sealed.slice(prefix.length)).reverse().join("");
  },
};

function setup(withSecrets = true) {
  const clock = new FakeClock();
  const persistence = new InMemoryPersistence();
  const queue = new InMemoryRunQueue();
  const ids = new SequentialIdGenerator("id");
  const deps = { persistence, clock, ids, queue, ...(withSecrets ? { secrets } : {}) };
  const stored = (id: ConversationId) =>
    persistence.withTenant(TENANT_A, (r) => r.endUserCredentials.get(id));
  const conversations = () =>
    persistence.withTenant(
      TENANT_A,
      async (r) => (await r.conversations.listByUser("nobody")).length,
    );
  return { deps, clock, persistence, stored, conversations };
}

const start = (w: ReturnType<typeof setup>, endUserToken?: { token: string; expiresAt?: number }) =>
  startConversation(w.deps, {
    tenantId: TENANT_A,
    botVersionId: BOT,
    ...(endUserToken === undefined ? {} : { endUserToken }),
  });

describe("the person's credential, when a conversation starts", () => {
  it("stores it sealed for that conversation, for at most a day", async () => {
    const w = setup();
    const r = await start(w, { token: "1|person-token" });
    if (!r.ok) throw new Error("setup");
    const stored = await w.stored(r.value.id);
    expect(stored?.sealed).not.toContain("1|person-token");
    expect(secrets.open(stored?.sealed ?? "", r.value.id)).toBe("1|person-token");
    expect(stored?.expiresAt).toBe(asInstant(w.clock.now() + DAY));
  });

  it("honours an earlier expiry from the company and caps a later one", async () => {
    const w = setup();
    const soon = await start(w, { token: "1|person-token", expiresAt: w.clock.now() + 60_000 });
    const late = await start(w, { token: "1|person-token", expiresAt: w.clock.now() + 30 * DAY });
    if (!soon.ok || !late.ok) throw new Error("setup");
    expect((await w.stored(soon.value.id))?.expiresAt).toBe(asInstant(w.clock.now() + 60_000));
    expect((await w.stored(late.value.id))?.expiresAt).toBe(asInstant(w.clock.now() + DAY));
  });

  it("stores nothing, and creates no conversation, when the credential is not acceptable", async () => {
    for (const bad of [
      { token: "" },
      { token: "short" },
      { token: "has a space in it" },
      { token: "x".repeat(5_000) },
      { token: "ok-token-1234", expiresAt: 1 },
      { token: "ok-token-1234", expiresAt: Number.NaN },
    ]) {
      const w = setup();
      const r = await start(w, bad);
      expect([JSON.stringify(bad).slice(0, 40), !r.ok && r.error.code]).toEqual([
        JSON.stringify(bad).slice(0, 40),
        "VALIDATION_FAILED",
      ]);
      expect(
        await w.persistence.withTenant(TENANT_A, (r2) =>
          r2.conversations.get(asConversationId("id-1")),
        ),
      ).toBeUndefined();
    }
  });

  it("refuses to store it plain when the server has no secrets key", async () => {
    const w = setup(false);
    const r = await start(w, { token: "1|person-token" });
    expect(!r.ok && r.error).toMatchObject({ code: "INTERNAL_ERROR", fault: "platform" });
    expect(
      await w.persistence.withTenant(TENANT_A, (x) =>
        x.conversations.get(asConversationId("id-1")),
      ),
    ).toBeUndefined();
  });

  it("starts as before without one", async () => {
    const w = setup(false);
    const r = await start(w);
    if (!r.ok) throw new Error("setup");
    expect(await w.stored(r.value.id)).toBeUndefined();
  });
});

describe("the person's credential, on each message", () => {
  async function conversation(w: ReturnType<typeof setup>) {
    const r = await start(w, { token: "1|first-token" });
    if (!r.ok) throw new Error("setup");
    return r.value.id;
  }
  const send = (
    w: ReturnType<typeof setup>,
    id: ConversationId,
    endUserToken?: { token: string; expiresAt?: number },
  ) =>
    handleMessage(w.deps, {
      tenantId: TENANT_A,
      conversationId: id,
      text: "hello",
      ...(endUserToken === undefined ? {} : { endUserToken }),
    });

  it("replaces the stored one with the new one", async () => {
    const w = setup();
    const id = await conversation(w);
    expect((await send(w, id, { token: "2|second-token" })).ok).toBe(true);
    expect(secrets.open((await w.stored(id))?.sealed ?? "", id)).toBe("2|second-token");
  });

  it("keeps the stored one when the message brings none", async () => {
    const w = setup();
    const id = await conversation(w);
    expect((await send(w, id)).ok).toBe(true);
    expect(secrets.open((await w.stored(id))?.sealed ?? "", id)).toBe("1|first-token");
  });

  it("creates no run and keeps the old credential when the new one is not acceptable", async () => {
    const w = setup();
    const id = await conversation(w);
    const r = await send(w, id, { token: "bad token" });
    expect(!r.ok && r.error.code).toBe("VALIDATION_FAILED");
    expect(secrets.open((await w.stored(id))?.sealed ?? "", id)).toBe("1|first-token");
    expect(await w.persistence.withTenant(TENANT_A, (x) => x.items.list(id))).toEqual([]);
  });
});
