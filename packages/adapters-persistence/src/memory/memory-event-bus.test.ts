import { asRunId } from "@chatbot/domain";
import { TENANT_A, eventBusContract, sleep } from "@chatbot/ports/testing";
import { describe, expect, it } from "vitest";

import { MemoryEventBus } from "./memory-event-bus";

eventBusContract("MemoryEventBus", () => Promise.resolve({ bus: new MemoryEventBus() }));

describe("MemoryEventBus retention", () => {
  const ref = { tenantId: TENANT_A, runId: asRunId("00000000-0000-4000-8000-0000000000aa") };

  it("drops a run's events a while after its done event, and not before", async () => {
    const bus = new MemoryEventBus({ retentionMs: 60 });
    await bus.publish(ref, { type: "run.step.started", stepIndex: 0 }, "a");
    await bus.publish(ref, { type: "done", status: "completed" }, "done");
    expect(await bus.read(ref)).toHaveLength(2);
    await sleep(150);
    expect(await bus.read(ref)).toEqual([]);
    expect(bus.size).toBe(0);
  });

  it("keeps the events of a run that has not finished", async () => {
    const bus = new MemoryEventBus({ retentionMs: 30 });
    await bus.publish(ref, { type: "run.step.started", stepIndex: 0 }, "a");
    await sleep(100);
    expect(await bus.read(ref)).toHaveLength(1);
  });
});
