import { asRunId, asTenantId } from "@chatbot/domain";
import { runQueueContract, sleep, waitFor } from "@chatbot/ports/testing";
import { describe, expect, it } from "vitest";

import { MemoryRunQueue } from "./memory-run-queue";

runQueueContract("MemoryRunQueue", () => {
  const queue = new MemoryRunQueue({ maxAttempts: 3, backoffMs: 5 });
  return Promise.resolve({ queue, consumer: queue });
});

const job = (id: string) => ({ tenantId: asTenantId("t"), runId: asRunId(id) });

describe("MemoryRunQueue specifics", () => {
  it("waits for the backoff before redelivering a failed job", async () => {
    const queue = new MemoryRunQueue({ maxAttempts: 2, backoffMs: 120 });
    const at: number[] = [];
    await queue.enqueue(job("r1"));
    await queue.start(() => {
      at.push(Date.now());
      return at.length === 1 ? Promise.reject(new Error("boom")) : Promise.resolve();
    });
    await waitFor(() => at.length === 2, 3_000);
    expect((at[1] ?? 0) - (at[0] ?? 0)).toBeGreaterThanOrEqual(100);
    await queue.close();
  });

  it("runs jobs one after another, never two at once", async () => {
    const queue = new MemoryRunQueue();
    let active = 0;
    let peak = 0;
    let done = 0;
    await queue.start(async () => {
      active += 1;
      peak = Math.max(peak, active);
      await sleep(20);
      active -= 1;
      done += 1;
    });
    await queue.enqueue(job("a"));
    await queue.enqueue(job("b"));
    await queue.enqueue(job("c"));
    await waitFor(() => done === 3);
    expect(peak).toBe(1);
    await queue.close();
  });

  it("forgets finished jobs so memory does not grow forever", async () => {
    const queue = new MemoryRunQueue({ keepFinished: 2 });
    let done = 0;
    await queue.start(() => {
      done += 1;
      return Promise.resolve();
    });
    for (const id of ["a", "b", "c", "d"]) await queue.enqueue(job(id));
    await waitFor(() => done === 4);
    expect(queue.size).toBeLessThanOrEqual(2);
    await queue.close();
  });

  it("keeps working when a handler never throws but the queue is closed mid-run", async () => {
    const queue = new MemoryRunQueue();
    let started = false;
    await queue.start(async () => {
      started = true;
      await sleep(50);
    });
    await queue.enqueue(job("x"));
    await waitFor(() => started);
    await expect(queue.close()).resolves.toBeUndefined();
  });
});
