import { scripts } from "@chatbot/adapters-llm/fake";
import { asRunId, asTenantId } from "@chatbot/domain";
import { describe, expect, it } from "vitest";

import { createWorld } from "../testing/world.testkit";
import { cancelRun } from "./cancel-run";

const world = () => createWorld({ script: scripts.plainAnswer("hi") });

describe("cancelRun", () => {
  it("cancels a queued run, removes its job and emits run.cancelled then done", async () => {
    const w = world();
    const runId = await w.send(await w.conversation(), "hello");
    const result = await w.cancel(runId);
    expect(result).toMatchObject({ ok: true, value: { status: "cancelled" } });
    expect(w.queue.pending).toBe(0);
    const types = (await w.eventsOf(runId)).map((e) => e.type);
    expect(types).toEqual(["run.cancelled", "done"]);
    expect(await w.execute(runId)).toMatchObject({ kind: "already_terminal" });
    expect(w.llmCalls).toBe(0);
  });

  it("flags a run that is in progress and leaves the stop to the worker", async () => {
    const w = world();
    const runId = await w.send(await w.conversation(), "hello");
    await w.persistence.withTenant(w.tenantId, (r) => r.runs.transition(runId, "queued", "take"));
    const result = await w.cancel(runId);
    expect(result).toMatchObject({
      ok: true,
      value: { status: "in_progress", cancelRequested: true },
    });
    expect(await w.eventsOf(runId)).toEqual([]);
  });

  it("cancels a run that waits for approval", async () => {
    const w = world();
    const runId = await w.send(await w.conversation(), "hello");
    await w.persistence.withTenant(w.tenantId, async (r) => {
      await r.runs.transition(runId, "queued", "take");
      await r.runs.transition(runId, "in_progress", "require_action");
    });
    expect(await w.cancel(runId)).toMatchObject({ ok: true, value: { status: "cancelled" } });
    expect((await w.eventsOf(runId)).map((e) => e.type)).toEqual(["run.cancelled", "done"]);
  });

  it("is a no-op on a terminal run and returns it", async () => {
    const w = world();
    const runId = await w.send(await w.conversation(), "hello");
    await w.execute(runId);
    const before = await w.eventsOf(runId);
    expect(await w.cancel(runId)).toMatchObject({ ok: true, value: { status: "completed" } });
    expect(await w.eventsOf(runId)).toEqual(before);
  });

  it("answers RESOURCE_NOT_FOUND for an unknown run and for another tenant's run", async () => {
    const w = world();
    const runId = await w.send(await w.conversation(), "hello");
    const deps = { persistence: w.persistence, queue: w.queue, events: w.events, clock: w.clock };
    const unknown = await cancelRun(deps, { tenantId: w.tenantId, runId: asRunId("nope") });
    const cross = await cancelRun(deps, { tenantId: asTenantId("tenant-b"), runId });
    expect(unknown).toMatchObject({ ok: false, error: { code: "RESOURCE_NOT_FOUND" } });
    expect(cross).toEqual(unknown);
  });
});
