import { asRunId } from "@chatbot/domain";
import { TENANT_A, eventBusContract } from "@chatbot/ports/testing";
import { Redis } from "ioredis";
import { describe, expect, it } from "vitest";

import { RedisEventBus } from "./redis-event-bus";

// Integration test: needs a real Redis (`pnpm infra:up`, then REDIS_URL=redis://localhost:6379).
const url = process.env["REDIS_URL"];

if (url === undefined) {
  describe.skip("RedisEventBus (set REDIS_URL to run)", () => {
    it("is skipped without Redis", () => {
      expect(true).toBe(true);
    });
  });
} else {
  const prefix = `test:${String(Date.now())}:${String(Math.floor(Math.random() * 1e9))}:`;
  eventBusContract("RedisEventBus", () => {
    const redis = new Redis(url);
    const bus = new RedisEventBus(redis, { keyPrefix: `${prefix}${String(Math.random())}:` });
    return Promise.resolve({
      bus,
      close: async () => {
        await redis.quit();
      },
    });
  });

  describe("RedisEventBus specifics", () => {
    it("expires the stream after the run ends", async () => {
      const redis = new Redis(url);
      const bus = new RedisEventBus(redis, { keyPrefix: `${prefix}ttl:`, retentionSeconds: 100 });
      const ref = { tenantId: TENANT_A, runId: asRunId("run-ttl") };
      await bus.publish(ref, { type: "run.step.started", stepIndex: 0 }, "a");
      const key = `${prefix}ttl:{${TENANT_A}:run-ttl}:stream`;
      expect(await redis.ttl(key)).toBe(-1);
      await bus.publish(ref, { type: "done", status: "completed" }, "done");
      expect(await redis.ttl(key)).toBeGreaterThan(0);
      await redis.quit();
    });
  });
}
