import { asRunId, type RunEvent } from "@chatbot/domain";
import { describe, expect, it } from "vitest";

import type { EventBus } from "../events";
import { TENANT_A, TENANT_B, waitFor } from "./builders";

export interface EventBusHarness {
  readonly bus: EventBus;
  close?(): Promise<void>;
}

const run1 = { tenantId: TENANT_A, runId: asRunId("run-1") };
const run2 = { tenantId: TENANT_A, runId: asRunId("run-2") };

/** Every `EventBus` implementation, in memory or Redis, must pass this suite. */
export function eventBusContract(name: string, create: () => Promise<EventBusHarness>): void {
  describe(`EventBus contract: ${name}`, () => {
    async function withHarness(fn: (bus: EventBus) => Promise<void>): Promise<void> {
      const harness = await create();
      try {
        await fn(harness.bus);
      } finally {
        await harness.close?.();
      }
    }

    it("assigns sequential ids per run, independent between runs", () =>
      withHarness(async (bus) => {
        const a = await bus.publish(run1, { type: "run.step.started", stepIndex: 0 }, "a");
        const b = await bus.publish(run1, { type: "run.step.started", stepIndex: 1 }, "b");
        const other = await bus.publish(run2, { type: "run.step.started", stepIndex: 0 }, "a");
        expect([a.id, b.id, other.id]).toEqual([1, 2, 1]);
        expect(a.runId).toBe(run1.runId);
      }));

    it("returns the stored event for a repeated dedupe key and does not add another", () =>
      withHarness(async (bus) => {
        const first = await bus.publish(
          run1,
          { type: "message.delta", stepIndex: 0, text: "hi" },
          "d1",
        );
        const again = await bus.publish(
          run1,
          { type: "message.delta", stepIndex: 0, text: "hi" },
          "d1",
        );
        expect(again).toEqual(first);
        expect(await bus.read(run1)).toHaveLength(1);
      }));

    it("replays in order by id and resumes after Last-Event-ID without loss", () =>
      withHarness(async (bus) => {
        for (let i = 0; i < 5; i += 1) {
          await bus.publish(run1, { type: "run.step.started", stepIndex: i }, `s${String(i)}`);
        }
        const all = await bus.read(run1);
        expect(all.map((e) => e.id)).toEqual([1, 2, 3, 4, 5]);
        const resumed = await bus.read(run1, { afterId: 3 });
        expect(resumed.map((e) => e.id)).toEqual([4, 5]);
        expect(await bus.read(run1, { afterId: 5 })).toEqual([]);
      }));

    it("replays nothing for a run that has no events", () =>
      withHarness(async (bus) => {
        expect(await bus.read(run2)).toEqual([]);
      }));

    it("keeps streams of different tenants apart even for the same run id", () =>
      withHarness(async (bus) => {
        await bus.publish(run1, { type: "run.step.started", stepIndex: 0 }, "a");
        expect(await bus.read({ tenantId: TENANT_B, runId: run1.runId })).toEqual([]);
      }));

    it("follows: replays from the cursor, then live events, and ends after done", () =>
      withHarness(async (bus) => {
        await bus.publish(run1, { type: "run.step.started", stepIndex: 0 }, "a");
        await bus.publish(run1, { type: "run.step.started", stepIndex: 1 }, "b");
        const seen: RunEvent[] = [];
        const reader = (async () => {
          for await (const event of bus.follow(run1, { afterId: 1 })) seen.push(event);
        })();
        await waitFor(() => seen.length === 1);
        await bus.publish(run1, { type: "message.delta", stepIndex: 1, text: "live" }, "c");
        await bus.publish(run1, { type: "done", status: "completed" }, "done");
        await reader;
        expect(seen.map((e) => e.id)).toEqual([2, 3, 4]);
        expect(seen.at(-1)?.type).toBe("done");
      }));

    it("stops following when the reader's stop signal turns true, without ending the run", () =>
      withHarness(async (bus) => {
        await bus.publish(run1, { type: "run.step.started", stepIndex: 0 }, "a");
        const stop = { aborted: false };
        const seen: RunEvent[] = [];
        const reader = (async () => {
          for await (const event of bus.follow(run1, { stop })) seen.push(event);
        })();
        await waitFor(() => seen.length === 1);
        stop.aborted = true;
        await reader;
        expect(await bus.read(run1)).toHaveLength(1);
      }));
  });
}
