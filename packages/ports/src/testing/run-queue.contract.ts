import { asRunId, asTenantId } from "@chatbot/domain";
import { describe, expect, it } from "vitest";

import type { JobAttempt, RunJob, RunJobConsumer, RunQueue } from "../queue";
import { sleep, waitFor } from "./builders";

export interface RunQueueHarness {
  readonly queue: RunQueue;
  readonly consumer: RunJobConsumer;
  close?(): Promise<void>;
}

const job = (id: string): RunJob => ({ tenantId: asTenantId("tenant-a"), runId: asRunId(id) });

/** Every `RunQueue` implementation, in memory or BullMQ, must pass this suite. */
export function runQueueContract(name: string, create: () => Promise<RunQueueHarness>): void {
  describe(`RunQueue contract: ${name}`, () => {
    async function withHarness(fn: (h: RunQueueHarness) => Promise<void>): Promise<void> {
      const harness = await create();
      try {
        await fn(harness);
      } finally {
        await harness.consumer.close();
        await harness.close?.();
      }
    }

    it("processes a job once even when the same run is enqueued twice", () =>
      withHarness(async ({ queue, consumer }) => {
        const handled: string[] = [];
        await queue.enqueue(job("run-1"));
        await queue.enqueue(job("run-1"));
        await consumer.start((j) => {
          handled.push(j.runId);
          return Promise.resolve();
        });
        await waitFor(() => handled.length >= 1);
        await sleep(100);
        expect(handled).toEqual(["run-1"]);
      }));

    it("processes a resumed run again after it finished, once per resume key", () =>
      withHarness(async ({ queue, consumer }) => {
        const handled: string[] = [];
        await queue.enqueue(job("run-r"));
        await consumer.start((j) => {
          handled.push(j.runId);
          return Promise.resolve();
        });
        await waitFor(() => handled.length >= 1);
        // The run paused, was decided, and must go back to a worker (same run id, new key).
        await queue.enqueue({ ...job("run-r"), resumeKey: "decision-1" });
        await queue.enqueue({ ...job("run-r"), resumeKey: "decision-1" });
        await waitFor(() => handled.length >= 2);
        await sleep(100);
        expect(handled).toEqual(["run-r", "run-r"]);
      }));

    it("redelivers a job whose handler failed and completes it on a later attempt", () =>
      withHarness(async ({ queue, consumer }) => {
        const attempts: JobAttempt[] = [];
        await queue.enqueue(job("run-2"));
        await consumer.start((_j, attempt) => {
          attempts.push(attempt);
          return attempt.attempt === 1
            ? Promise.reject(new Error("worker died"))
            : Promise.resolve();
        });
        await waitFor(() => attempts.length >= 2);
        expect(attempts.map((a) => a.attempt)).toEqual([1, 2]);
        expect(attempts[0]?.isLastAttempt).toBe(false);
        expect(attempts[0]?.maxAttempts).toBeGreaterThan(1);
      }));

    it("flags the final attempt and stops redelivering after it", () =>
      withHarness(async ({ queue, consumer }) => {
        const attempts: JobAttempt[] = [];
        await queue.enqueue(job("run-3"));
        await consumer.start((_j, attempt) => {
          attempts.push(attempt);
          return Promise.reject(new Error("always fails"));
        });
        await waitFor(() => attempts.some((a) => a.isLastAttempt));
        await sleep(200);
        const last = attempts.at(-1);
        expect(last?.isLastAttempt).toBe(true);
        expect(last?.attempt).toBe(last?.maxAttempts);
      }));

    it("removes a job that has not started", () =>
      withHarness(async ({ queue, consumer }) => {
        const handled: string[] = [];
        await queue.enqueue(job("run-4"));
        expect(await queue.remove(asRunId("run-4"))).toBe(true);
        expect(await queue.remove(asRunId("never-enqueued"))).toBe(false);
        await consumer.start((j) => {
          handled.push(j.runId);
          return Promise.resolve();
        });
        await sleep(150);
        expect(handled).toEqual([]);
      }));
  });
}
