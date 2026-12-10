import { asCallId, asRunId, asTenantId } from "@chatbot/domain";
import { describe, expect, it } from "vitest";

import { eventBusContract } from "./event-bus.contract";
import { FakeClock, SequentialIdGenerator } from "./clock-and-ids";
import { FakeSkillExecutor } from "./fake-skill-executor";
import { InMemoryEventBus } from "./in-memory-event-bus";
import { InMemoryPersistence } from "./in-memory-persistence";
import { InMemoryRunQueue } from "./in-memory-run-queue";
import { persistenceContract } from "./persistence.contract";
import { runQueueContract } from "./run-queue.contract";

persistenceContract("InMemoryPersistence", () =>
  Promise.resolve({ persistence: new InMemoryPersistence() }),
);
eventBusContract("InMemoryEventBus", () => Promise.resolve({ bus: new InMemoryEventBus() }));
runQueueContract("InMemoryRunQueue", () => {
  const queue = new InMemoryRunQueue({ maxAttempts: 3 });
  return Promise.resolve({ queue, consumer: queue });
});

describe("FakeClock and SequentialIdGenerator", () => {
  it("advances only when told and numbers ids in order", () => {
    const clock = new FakeClock(100);
    expect(clock.now()).toBe(100);
    clock.advance(50);
    expect(clock.now()).toBe(150);
    const ids = new SequentialIdGenerator("id");
    expect([ids.next(), ids.next()]).toEqual(["id-1", "id-2"]);
  });
});

describe("FakeSkillExecutor", () => {
  const call = (key: string) => ({
    tenantId: asTenantId("t"),
    runId: asRunId("r"),
    stepIndex: 0,
    callId: asCallId("c1"),
    skill: "crm__lookup",
    arguments: {},
    idempotencyKey: key,
  });

  it("applies the effect once per idempotency key and replays the stored outcome", async () => {
    const skills = new FakeSkillExecutor({ crm__lookup: () => ({ ok: true, data: { n: 1 } }) });
    const first = await skills.execute(call("k"));
    const again = await skills.execute(call("k"));
    expect(again).toEqual(first);
    expect(skills.effects).toHaveLength(1);
    await skills.execute(call("k2"));
    expect(skills.effects).toHaveLength(2);
    expect(skills.invocations).toBe(3);
  });

  it("returns a tool error as data for an unknown skill", async () => {
    const skills = new FakeSkillExecutor({});
    const outcome = await skills.execute(call("k"));
    expect(outcome).toMatchObject({ ok: false, error: { code: "skill.error.http" } });
  });

  it("can crash after the effect is applied but before the caller sees the result", async () => {
    const skills = new FakeSkillExecutor({ crm__lookup: () => ({ ok: true, data: 1 }) });
    skills.crashAfterEffectOnce("k");
    await expect(skills.execute(call("k"))).rejects.toThrow("simulated worker crash");
    expect(skills.effects).toHaveLength(1);
    await expect(skills.execute(call("k"))).resolves.toEqual({ ok: true, data: 1 });
    expect(skills.effects).toHaveLength(1);
  });
});
