import { asRunId, asTenantId } from "@chatbot/domain";
import { runQueueContract, sleep, waitFor } from "@chatbot/ports/testing";
import { describe, expect, it } from "vitest";

import { BullRunQueue } from "./bullmq-run-queue";

// Integration test: needs a real Redis (`pnpm infra:up`, then REDIS_URL=redis://localhost:6379).
const url = process.env["REDIS_URL"];

if (url === undefined) {
  describe.skip("BullRunQueue (set REDIS_URL to run)", () => {
    it("is skipped without Redis", () => {
      expect(true).toBe(true);
    });
  });
} else {
  const unique = () => `test-${String(Date.now())}-${String(Math.floor(Math.random() * 1e9))}`;
  const make = (
    queueName: string,
    extra: Partial<ConstructorParameters<typeof BullRunQueue>[0]> = {},
  ) =>
    new BullRunQueue({
      redisUrl: url,
      queueName,
      maxAttempts: 3,
      backoffMs: 20,
      ...extra,
    });

  runQueueContract("BullRunQueue", () => {
    const queue = make(unique());
    return Promise.resolve({ queue, consumer: queue, close: () => queue.shutdown() });
  });

  describe("BullRunQueue specifics", () => {
    it("takes over a job whose worker died mid-run and completes it", async () => {
      const name = unique();
      const dying = make(name, { lockDurationMs: 500, stalledIntervalMs: 250 });
      const survivor = make(name, { lockDurationMs: 500, stalledIntervalMs: 250 });
      const started: string[] = [];
      const completed: string[] = [];
      const job = { tenantId: asTenantId("t"), runId: asRunId("run-crash") };

      await dying.start(() => {
        started.push("dying");
        return new Promise<void>(() => undefined); // never finishes: the worker is killed
      });
      await dying.enqueue(job);
      await waitFor(() => started.length === 1);
      await dying.crash();

      await survivor.start((j) => {
        completed.push(j.runId);
        return Promise.resolve();
      });
      await waitFor(() => completed.length === 1, 15_000);
      expect(completed).toEqual(["run-crash"]);
      await sleep(300);
      expect(completed).toHaveLength(1);
      await survivor.shutdown();
      await dying.shutdown();
    }, 30_000);

    it("carries ids only in the job payload", async () => {
      const queue = make(unique());
      const seen: unknown[] = [];
      await queue.enqueue({ tenantId: asTenantId("t"), runId: asRunId("run-ids") });
      await queue.start((j) => {
        seen.push(j);
        return Promise.resolve();
      });
      await waitFor(() => seen.length === 1);
      expect(Object.keys(seen[0] as object).sort()).toEqual(["runId", "tenantId"]);
      await queue.shutdown();
    });
  });
}
