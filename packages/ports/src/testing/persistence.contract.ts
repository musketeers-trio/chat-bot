import {
  asCallId,
  asConversationId,
  asEndUserId,
  asInstant,
  asRunId,
  type Conversation,
  type TenantId,
} from "@chatbot/domain";
import { describe, expect, it } from "vitest";

import type { Persistence } from "../persistence";
import {
  CONV_1,
  RUN_1,
  RUN_2,
  TENANT_A,
  TENANT_B,
  sampleApproval,
  sampleConversation,
  sampleRun,
  sampleStep,
  sampleUserItem,
  uuidFor,
} from "./builders";

export interface PersistenceHarness {
  readonly persistence: Persistence;
  close?(): Promise<void>;
}

/** Every `Persistence` implementation, in memory or Postgres, must pass this suite. */
export function persistenceContract(name: string, create: () => Promise<PersistenceHarness>): void {
  describe(`Persistence contract: ${name}`, () => {
    async function withHarness(fn: (p: Persistence) => Promise<void>): Promise<void> {
      const harness = await create();
      try {
        await fn(harness.persistence);
      } finally {
        await harness.close?.();
      }
    }
    const inTenant = <T>(
      p: Persistence,
      tenant: TenantId,
      fn: Parameters<Persistence["withTenant"]>[1],
    ) => p.withTenant(tenant, fn) as Promise<T>;

    it("stores and reads a conversation, and returns undefined for an unknown id", () =>
      withHarness(async (p) => {
        await p.withTenant(TENANT_A, async (r) => {
          await r.conversations.create(sampleConversation());
          expect(await r.conversations.get(CONV_1)).toEqual(sampleConversation());
          expect(await r.conversations.get(asConversationId(uuidFor("missing")))).toBeUndefined();
        });
      }));

    it("keeps the owner and title of a conversation and lets the title be changed", () =>
      withHarness(async (p) => {
        const owned = sampleConversation({
          userId: "00000000-0000-4000-8000-0000000000a1",
          title: "First",
        });
        await p.withTenant(TENANT_A, async (r) => {
          await r.conversations.create(owned);
          expect(await r.conversations.get(CONV_1)).toEqual(owned);
          await r.conversations.rename(CONV_1, "Renamed");
          expect(await r.conversations.get(CONV_1)).toEqual({ ...owned, title: "Renamed" });
        });
      }));

    it("keeps who is talking when the company gave an id, and none when it did not", () =>
      withHarness(async (p) => {
        const ana = sampleConversation({ endUserId: asEndUserId("45") });
        const nobody = sampleConversation({ id: asConversationId(uuidFor("anon")) });
        await p.withTenant(TENANT_A, async (r) => {
          await r.conversations.create(ana);
          await r.conversations.create(nobody);
          expect(await r.conversations.get(CONV_1)).toEqual(ana);
          const stored = await r.conversations.get(nobody.id);
          expect(stored).toEqual(nobody);
          expect(stored).not.toHaveProperty("endUserId");
        });
      }));

    it("keeps the app the thread was opened for, and none when it was not", () =>
      withHarness(async (p) => {
        const tienda = sampleConversation({ appId: "00000000-0000-4000-8000-0000000000d1" });
        const loose = sampleConversation({ id: asConversationId(uuidFor("loose")) });
        await p.withTenant(TENANT_A, async (r) => {
          await r.conversations.create(tienda);
          await r.conversations.create(loose);
          expect(await r.conversations.get(CONV_1)).toEqual(tienda);
          expect(await r.conversations.get(loose.id)).toEqual(loose);
          expect(await r.conversations.get(loose.id)).not.toHaveProperty("appId");
          const mine = sampleConversation({
            id: asConversationId(uuidFor("mine")),
            userId: "00000000-0000-4000-8000-0000000000a1",
            appId: "00000000-0000-4000-8000-0000000000d1",
          });
          await r.conversations.create(mine);
          const listed = await r.conversations.listByUser("00000000-0000-4000-8000-0000000000a1");
          expect(listed.map((s) => s.conversation)).toEqual([mine]);
        });
      }));

    it("lists only the user's conversations, most recently active first, within the tenant", () =>
      withHarness(async (p) => {
        const ana = "00000000-0000-4000-8000-0000000000a1";
        const leo = "00000000-0000-4000-8000-0000000000a2";
        const conv = (name: string, userId: string, createdAt: number) =>
          sampleConversation({
            id: asConversationId(uuidFor(name)),
            userId,
            createdAt: asInstant(createdAt),
          });
        const older = conv("older", ana, 10);
        const newer = conv("newer", ana, 20);
        await p.withTenant(TENANT_A, async (r) => {
          await r.conversations.create(older);
          await r.conversations.create(newer);
          await r.conversations.create(conv("leos", leo, 30));
          expect((await r.conversations.listByUser(ana)).map((s) => s.conversation.id)).toEqual([
            newer.id,
            older.id,
          ]);
          // A message in the older thread makes it the most recently active.
          await r.items.append([
            sampleUserItem("m", "hi", { conversationId: older.id, createdAt: asInstant(99) }),
          ]);
          const listed = await r.conversations.listByUser(ana);
          expect(listed.map((s) => [s.conversation.id, s.updatedAt])).toEqual([
            [older.id, 99],
            [newer.id, 20],
          ]);
          expect(await r.conversations.listByUser("00000000-0000-4000-8000-0000000000ff")).toEqual(
            [],
          );
        });
        await p.withTenant(TENANT_B, async (r) => {
          expect(await r.conversations.listByUser(ana)).toEqual([]);
        });
      }));

    it("lists only the person's conversations by end-user id, most recently active first, within the tenant", () =>
      withHarness(async (p) => {
        const conv = (name: string, over: Partial<Conversation>, createdAt: number) =>
          sampleConversation({
            id: asConversationId(uuidFor(name)),
            createdAt: asInstant(createdAt),
            ...over,
          });
        const older = conv("eu-older", { endUserId: asEndUserId("cust-1") }, 10);
        const newer = conv("eu-newer", { endUserId: asEndUserId("cust-1") }, 20);
        await p.withTenant(TENANT_A, async (r) => {
          await r.conversations.create(older);
          await r.conversations.create(newer);
          await r.conversations.create(conv("eu-other", { endUserId: asEndUserId("cust-2") }, 30));
          // Neither a console user's thread nor one that names no person is anybody's.
          await r.conversations.create(
            conv("eu-console", { userId: "00000000-0000-4000-8000-0000000000a1" }, 40),
          );
          await r.conversations.create(conv("eu-none", {}, 50));
          expect(
            (await r.conversations.listByEndUser(asEndUserId("cust-1"))).map(
              (s) => s.conversation.id,
            ),
          ).toEqual([newer.id, older.id]);
          await r.items.append([
            sampleUserItem("eu-m", "hi", { conversationId: older.id, createdAt: asInstant(99) }),
          ]);
          expect(
            (await r.conversations.listByEndUser(asEndUserId("cust-1"))).map((s) => [
              s.conversation.id,
              s.updatedAt,
            ]),
          ).toEqual([
            [older.id, 99],
            [newer.id, 20],
          ]);
          expect(await r.conversations.listByEndUser(asEndUserId("nobody"))).toEqual([]);
        });
        await p.withTenant(TENANT_B, async (r) => {
          expect(await r.conversations.listByEndUser(asEndUserId("cust-1"))).toEqual([]);
        });
      }));

    it("deletes a conversation with its items, runs and steps, and leaves the others and other tenants alone", () =>
      withHarness(async (p) => {
        const other = sampleConversation({ id: asConversationId(uuidFor("other-conv")) });
        await p.withTenant(TENANT_A, async (r) => {
          await r.conversations.create(sampleConversation());
          await r.conversations.create(other);
          await r.runs.create(sampleRun());
          await r.steps.saveIfAbsent(sampleStep());
          await r.items.append([
            sampleUserItem("k", "bye"),
            sampleUserItem("o", "stay", { conversationId: other.id }),
          ]);
        });
        await p.withTenant(TENANT_B, async (r) => {
          await r.conversations.create(sampleConversation({ tenantId: TENANT_B }));
        });
        await p.withTenant(TENANT_A, async (r) => {
          await r.conversations.delete(CONV_1);
          expect(await r.conversations.get(CONV_1)).toBeUndefined();
          expect(await r.items.list(CONV_1)).toEqual([]);
          expect(await r.runs.get(RUN_1)).toBeUndefined();
          expect(await r.steps.list(RUN_1)).toEqual([]);
          expect(await r.conversations.get(other.id)).toBeDefined();
          expect(await r.items.list(other.id)).toHaveLength(1);
          await r.conversations.delete(asConversationId(uuidFor("never-existed")));
        });
        await p.withTenant(TENANT_B, async (r) => {
          expect(await r.conversations.get(CONV_1)).toBeDefined();
          await r.conversations.delete(CONV_1);
        });
        await p.withTenant(TENANT_A, async (r) => {
          expect(await r.conversations.get(other.id)).toBeDefined();
        });
      }));

    it("keeps the sealed credential of a conversation: the latest replaces the earlier, and it can be removed", () =>
      withHarness(async (p) => {
        await p.withTenant(TENANT_A, async (r) => {
          await r.conversations.create(sampleConversation());
          expect(await r.endUserCredentials.get(CONV_1)).toBeUndefined();
          await r.endUserCredentials.put(CONV_1, {
            sealed: "v1.first",
            expiresAt: asInstant(5_000),
          });
          await r.endUserCredentials.put(CONV_1, {
            sealed: "v1.second",
            expiresAt: asInstant(9_000),
          });
          expect(await r.endUserCredentials.get(CONV_1)).toEqual({
            sealed: "v1.second",
            expiresAt: asInstant(9_000),
          });
          await r.endUserCredentials.delete(CONV_1);
          expect(await r.endUserCredentials.get(CONV_1)).toBeUndefined();
          await r.endUserCredentials.delete(CONV_1);
        });
      }));

    it("never shows one tenant's credential to another, even for the same conversation id", () =>
      withHarness(async (p) => {
        await p.withTenant(TENANT_A, async (r) => {
          await r.conversations.create(sampleConversation());
          await r.endUserCredentials.put(CONV_1, { sealed: "v1.a", expiresAt: asInstant(5_000) });
        });
        await p.withTenant(TENANT_B, async (r) => {
          await r.conversations.create(sampleConversation({ tenantId: TENANT_B }));
          expect(await r.endUserCredentials.get(CONV_1)).toBeUndefined();
          await r.endUserCredentials.delete(CONV_1);
        });
        await p.withTenant(TENANT_A, async (r) => {
          expect((await r.endUserCredentials.get(CONV_1))?.sealed).toBe("v1.a");
        });
      }));

    it("removes the credential together with its conversation", () =>
      withHarness(async (p) => {
        await p.withTenant(TENANT_A, async (r) => {
          await r.conversations.create(sampleConversation());
          await r.endUserCredentials.put(CONV_1, { sealed: "v1.a", expiresAt: asInstant(5_000) });
          await r.conversations.delete(CONV_1);
          expect(await r.endUserCredentials.get(CONV_1)).toBeUndefined();
        });
      }));

    it("keeps an approval once per call and lists a run's approvals oldest first", () =>
      withHarness(async (p) => {
        await p.withTenant(TENANT_A, async (r) => {
          await r.conversations.create(sampleConversation());
          await r.runs.create(sampleRun());
          expect(await r.approvals.get(RUN_1, asCallId("call-1"))).toBeUndefined();
          const first = await r.approvals.createIfAbsent(sampleApproval());
          expect(first).toEqual(sampleApproval());
          // A second attempt for the same call changes nothing and returns the stored one.
          const again = await r.approvals.createIfAbsent(sampleApproval({ inputHash: "other" }));
          expect(again).toEqual(sampleApproval());
          await r.approvals.createIfAbsent(
            sampleApproval({ callId: asCallId("call-2"), createdAt: asInstant(20) }),
          );
          expect((await r.approvals.listByRun(RUN_1)).map((a) => a.callId)).toEqual([
            asCallId("call-1"),
            asCallId("call-2"),
          ]);
          expect(await r.approvals.listByRun(RUN_2)).toEqual([]);
        });
      }));

    it("decides an approval only once, and records who and when", () =>
      withHarness(async (p) => {
        await p.withTenant(TENANT_A, async (r) => {
          await r.conversations.create(sampleConversation());
          await r.runs.create(sampleRun());
          await r.approvals.createIfAbsent(sampleApproval());
          const decided = await r.approvals.decide(RUN_1, asCallId("call-1"), {
            status: "approved",
            decidedAt: asInstant(50),
            decidedBy: "user:ana",
          });
          expect(decided).toEqual(
            sampleApproval({ status: "approved", decidedAt: asInstant(50), decidedBy: "user:ana" }),
          );
          // The second decision loses, whatever it says, and the first stays.
          expect(
            await r.approvals.decide(RUN_1, asCallId("call-1"), {
              status: "rejected",
              decidedAt: asInstant(60),
              decidedBy: "user:bob",
            }),
          ).toBeUndefined();
          expect((await r.approvals.get(RUN_1, asCallId("call-1")))?.status).toBe("approved");
          expect(
            await r.approvals.decide(RUN_1, asCallId("nope"), {
              status: "approved",
              decidedAt: asInstant(70),
              decidedBy: "user:ana",
            }),
          ).toBeUndefined();
        });
      }));

    it("never shows one tenant's approvals to another", () =>
      withHarness(async (p) => {
        await p.withTenant(TENANT_A, async (r) => {
          await r.conversations.create(sampleConversation());
          await r.runs.create(sampleRun());
          await r.approvals.createIfAbsent(sampleApproval());
        });
        await p.withTenant(TENANT_B, async (r) => {
          await r.conversations.create(sampleConversation({ tenantId: TENANT_B }));
          await r.runs.create(sampleRun({ tenantId: TENANT_B }));
          expect(await r.approvals.get(RUN_1, asCallId("call-1"))).toBeUndefined();
          expect(await r.approvals.listByRun(RUN_1)).toEqual([]);
          expect(
            await r.approvals.decide(RUN_1, asCallId("call-1"), {
              status: "approved",
              decidedAt: asInstant(5),
              decidedBy: "user:eve",
            }),
          ).toBeUndefined();
        });
        await p.withTenant(TENANT_A, async (r) => {
          expect((await r.approvals.get(RUN_1, asCallId("call-1")))?.status).toBe("pending");
        });
      }));

    it("removes a run's approvals together with its conversation", () =>
      withHarness(async (p) => {
        await p.withTenant(TENANT_A, async (r) => {
          await r.conversations.create(sampleConversation());
          await r.runs.create(sampleRun());
          await r.approvals.createIfAbsent(sampleApproval());
          await r.conversations.delete(CONV_1);
          expect(await r.approvals.get(RUN_1, asCallId("call-1"))).toBeUndefined();
        });
      }));

    it("appends items in order with sequential positions starting at 1", () =>
      withHarness(async (p) => {
        await p.withTenant(TENANT_A, async (r) => {
          await r.conversations.create(sampleConversation());
          const stored = await r.items.append([
            sampleUserItem("a", "one"),
            sampleUserItem("b", "two"),
          ]);
          expect(stored.map((i) => i.sequence)).toEqual([1, 2]);
          const more = await r.items.append([sampleUserItem("c", "three")]);
          expect(more.map((i) => i.sequence)).toEqual([3]);
          const log = await r.items.list(CONV_1);
          expect(log.map((i) => i.key)).toEqual(["a", "b", "c"]);
        });
      }));

    it("does not write an item twice for the same key", () =>
      withHarness(async (p) => {
        await p.withTenant(TENANT_A, async (r) => {
          await r.conversations.create(sampleConversation());
          const [first] = await r.items.append([sampleUserItem("k", "original")]);
          const [again] = await r.items.append([sampleUserItem("k", "different text")]);
          expect(again).toEqual(first);
          const log = await r.items.list(CONV_1);
          expect(log).toHaveLength(1);
          expect(await r.items.findByKey(CONV_1, "k")).toEqual(first);
          expect(await r.items.findByKey(CONV_1, "nope")).toBeUndefined();
        });
      }));

    it("applies a legal transition with its patch and refuses a lost or illegal one", () =>
      withHarness(async (p) => {
        await p.withTenant(TENANT_A, async (r) => {
          await r.conversations.create(sampleConversation());
          await r.runs.create(sampleRun());
          const taken = await r.runs.transition(RUN_1, "queued", "take", {
            startedAt: 5 as never,
          });
          expect(taken.ok && taken.value.status).toBe("in_progress");
          expect(taken.ok && taken.value.startedAt).toBe(5);

          const lost = await r.runs.transition(RUN_1, "queued", "take");
          expect(lost.ok).toBe(false);

          const illegal = await r.runs.transition(RUN_1, "in_progress", "resume");
          expect(illegal.ok).toBe(false);
          expect((await r.runs.get(RUN_1))?.status).toBe("in_progress");

          const failed = await r.runs.transition(RUN_1, "in_progress", "fail", {
            finishedAt: 9 as never,
            error: { code: "INTERNAL_ERROR", message: "boom", fault: "platform" },
          });
          expect(failed.ok && failed.value.error?.code).toBe("INTERNAL_ERROR");
          expect(failed.ok && failed.value.finishedAt).toBe(9);
        });
      }));

    it("sets the cancel flag on a live run and leaves a terminal run alone", () =>
      withHarness(async (p) => {
        await p.withTenant(TENANT_A, async (r) => {
          await r.conversations.create(sampleConversation());
          await r.runs.create(sampleRun());
          expect((await r.runs.requestCancel(RUN_1))?.cancelRequested).toBe(true);
          await r.runs.create(sampleRun({ id: RUN_2, status: "completed" }));
          expect((await r.runs.requestCancel(RUN_2))?.cancelRequested).toBe(false);
          expect(await r.runs.requestCancel(asRunId(uuidFor("unknown")))).toBeUndefined();
        });
      }));

    it("saves a step once per index, lists in order and marks completion", () =>
      withHarness(async (p) => {
        await p.withTenant(TENANT_A, async (r) => {
          await r.conversations.create(sampleConversation());
          await r.runs.create(sampleRun());
          const first = await r.steps.saveIfAbsent(sampleStep({ index: 0, text: "first" }));
          const dup = await r.steps.saveIfAbsent(sampleStep({ index: 0, text: "second try" }));
          expect(dup).toEqual(first);
          await r.steps.saveIfAbsent(sampleStep({ index: 1 }));
          await r.steps.markCompleted(RUN_1, 0);
          const steps = await r.steps.list(RUN_1);
          expect(steps.map((s) => [s.index, s.status])).toEqual([
            [0, "completed"],
            [1, "acting"],
          ]);
        });
      }));

    it("isolates tenants, even when two tenants use the same ids", () =>
      withHarness(async (p) => {
        await p.withTenant(TENANT_A, async (r) => {
          await r.conversations.create(sampleConversation());
          await r.runs.create(sampleRun());
          await r.items.append([sampleUserItem("k", "tenant a secret")]);
        });
        await p.withTenant(TENANT_B, async (r) => {
          expect(await r.conversations.get(CONV_1)).toBeUndefined();
          expect(await r.runs.get(RUN_1)).toBeUndefined();
          expect(await r.items.list(CONV_1)).toEqual([]);
          await r.conversations.create(sampleConversation({ tenantId: TENANT_B }));
          await r.runs.create(sampleRun({ tenantId: TENANT_B }));
          expect(await r.runs.requestCancel(RUN_1)).toMatchObject({
            tenantId: TENANT_B,
          });
        });
        await p.withTenant(TENANT_A, async (r) => {
          expect((await r.runs.get(RUN_1))?.cancelRequested).toBe(false);
        });
      }));

    it("rolls back every write when the unit of work throws", () =>
      withHarness(async (p) => {
        await expect(
          inTenant(p, TENANT_A, async (r) => {
            await r.conversations.create(sampleConversation());
            await r.runs.create(sampleRun());
            throw new Error("enqueue failed");
          }),
        ).rejects.toThrow("enqueue failed");
        await p.withTenant(TENANT_A, async (r) => {
          expect(await r.conversations.get(CONV_1)).toBeUndefined();
          expect(await r.runs.get(RUN_1)).toBeUndefined();
        });
      }));
  });
}
