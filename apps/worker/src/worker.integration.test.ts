import { FakeLlmProvider, scripts } from "@chatbot/adapters-llm";
import { BullRunQueue } from "@chatbot/adapters-queue";
import {
  PostgresPersistence,
  RedisEventBus,
  runMigrations,
  type SqlClient,
  type SqlPool,
} from "@chatbot/adapters-persistence";
import {
  handleMessage,
  processRunJob,
  startConversation,
  type RunEngineDeps,
} from "@chatbot/application";
import { DEFAULT_RUN_LIMITS, asBotVersionId, asRunId } from "@chatbot/domain";
import {
  FakeDigest,
  FakeSkillExecutor,
  InMemoryRunConfigurationSource,
  RecordingLogger,
  RecordingMeter,
  RecordingTracer,
  TENANT_A,
  waitFor,
} from "@chatbot/ports/testing";
import { PGlite } from "@electric-sql/pglite";
import { Redis } from "ioredis";
import { describe, expect, it } from "vitest";

// Needs a real Redis: REDIS_URL=redis://localhost:6379 pnpm test (after pnpm infra:up).
// Postgres is PGlite (real PostgreSQL in WebAssembly), so no Docker is needed for it.
const url = process.env["REDIS_URL"];

/** Waits until the run's closing `done` event is published (it comes after the saved status). */
const waitForDone = (events: RedisEventBus, runId: ReturnType<typeof asRunId>) =>
  waitFor(async () => {
    const all = await events.read({ tenantId: TENANT_A, runId });
    return all.at(-1)?.type === "done";
  }, 15_000);

function pglitePool(db: PGlite): SqlPool {
  const wrap = (target: Pick<PGlite, "query" | "exec">): SqlClient => ({
    query: async (text, params) => ({
      rows: (await target.query(text, params as unknown[] | undefined)).rows as never[],
    }),
    exec: async (text) => {
      await target.exec(text);
    },
  });
  return {
    ...wrap(db),
    transaction: (fn) => db.transaction((tx) => fn(wrap(tx as unknown as PGlite))),
  };
}

const crmTools = ["crm__lookup", "crm__orders", "crm__notes"].map((name) => ({
  name,
  description: name,
  inputSchema: { type: "object" } as const,
}));

if (url === undefined) {
  describe.skip("worker end to end (set REDIS_URL to run)", () => {
    it("is skipped without Redis", () => {
      expect(true).toBe(true);
    });
  });
} else {
  const unique = `it-${String(Date.now())}-${String(Math.floor(Math.random() * 1e9))}`;

  const bootstrap = async () => {
    const db = new PGlite();
    const pool = pglitePool(db);
    await runMigrations(pool);
    const persistence = new PostgresPersistence(pool);
    const redis = new Redis(url);
    const events = new RedisEventBus(redis, { keyPrefix: `${unique}:${String(Math.random())}:` });
    const queueOptions = {
      redisUrl: url,
      queueName: `${unique}-${String(Math.random())}`,
      maxAttempts: 3,
      backoffMs: 20,
      lockDurationMs: 500,
      stalledIntervalMs: 250,
    };
    const configurations = new InMemoryRunConfigurationSource();
    const botVersionId = asBotVersionId("00000000-0000-4000-8000-0000000000b1");
    configurations.set({
      botVersionId,
      systemPrompt: "e2e",
      model: "fake-model",
      tools: crmTools,
    });
    const tracer = new RecordingTracer();
    // Ids must be UUIDs for Postgres: pad a counter.
    let counter = 0;
    const uuids = {
      next: () => {
        counter += 1;
        return `00000000-0000-4000-8000-${String(counter).padStart(12, "0")}`;
      },
    };
    const clock = { now: () => Date.now() as never };
    const engine = (skills: FakeSkillExecutor): RunEngineDeps => ({
      persistence,
      llm: new FakeLlmProvider(
        scripts.chainedTools(
          [
            { name: "crm__lookup", arguments: { id: 1 } },
            { name: "crm__orders", arguments: { id: 1 } },
            { name: "crm__notes", arguments: { id: 1 } },
          ],
          "done",
        ),
      ),
      skills,
      digest: new FakeDigest(),
      events,
      configurations,
      clock,
      ids: uuids,
      tracer,
      meter: new RecordingMeter(),
      logger: new RecordingLogger(),
      limits: DEFAULT_RUN_LIMITS,
    });
    const producer = new BullRunQueue(queueOptions);
    const send = async () => {
      const conversation = await startConversation(
        { persistence, clock, ids: uuids },
        { tenantId: TENANT_A, botVersionId },
      );
      if (!conversation.ok) throw new Error(conversation.error.message);
      const sent = await handleMessage(
        { persistence, queue: producer, clock, ids: uuids },
        { tenantId: TENANT_A, conversationId: conversation.value.id, text: "go" },
      );
      if (!sent.ok) throw new Error(sent.error.message);
      return sent.value.runId;
    };
    return {
      persistence,
      events,
      tracer,
      producer,
      queueOptions,
      engine,
      send,
      async close() {
        await producer.shutdown();
        await redis.quit();
        await db.close();
      },
    };
  };

  const ok = () => ({ ok: true as const, data: 1 });
  const handlers = { crm__lookup: ok, crm__orders: ok, crm__notes: ok };

  describe("worker end to end: real Redis queue and event bus, real SQL", () => {
    it("completes a run with 3 tool calls: states, ordered events, one trace, no duplicate effect", async () => {
      const w = await bootstrap();
      const skills = new FakeSkillExecutor(handlers);
      await w.producer.start(processRunJob(w.engine(skills)));
      const runId = await w.send();
      await waitFor(async () => {
        const run = await w.persistence.withTenant(TENANT_A, (r) => r.runs.get(runId));
        return run?.status === "completed";
      }, 15_000);
      // The status is saved before the closing events are published: wait for the last one too.
      await waitForDone(w.events, runId);

      expect(skills.effects).toHaveLength(3);
      const events = await w.events.read({ tenantId: TENANT_A, runId });
      expect(events.map((e) => e.id)).toEqual(events.map((_, i) => i + 1));
      expect(events[0]?.type).toBe("run.created");
      expect(events.at(-1)?.type).toBe("done");
      expect(events.at(-2)?.type).toBe("run.completed");
      const resumed = await w.events.read({ tenantId: TENANT_A, runId }, { afterId: 5 });
      expect(resumed.map((e) => e.id)).toEqual(events.slice(5).map((e) => e.id));
      expect(new Set(w.tracer.spans.map((s) => s.kind))).toEqual(
        new Set(["invoke_agent", "chat", "execute_tool"]),
      );
      await w.close();
    }, 30_000);

    it("survives a worker killed mid-run: the next worker finishes it and no effect repeats", async () => {
      const w = await bootstrap();
      let hang = true;
      const skills = new FakeSkillExecutor({
        ...handlers,
        crm__orders: () => {
          if (hang) {
            hang = false;
            return new Promise<never>(() => undefined); // the first worker dies inside this call
          }
          return ok();
        },
      });
      const first = new BullRunQueue(w.queueOptions);
      const second = new BullRunQueue(w.queueOptions);
      let runId = asRunId("00000000-0000-4000-8000-000000000000");
      await first.start(processRunJob(w.engine(skills)));
      runId = await w.send();
      await waitFor(() => !hang, 15_000);
      await first.crash();

      await second.start(processRunJob(w.engine(skills)));
      await waitFor(async () => {
        const run = await w.persistence.withTenant(TENANT_A, (r) => r.runs.get(runId));
        return run?.status === "completed";
      }, 20_000);
      await waitForDone(w.events, runId);

      expect(skills.effects.map((c) => c.skill)).toEqual([
        "crm__lookup",
        "crm__orders",
        "crm__notes",
      ]);
      const events = await w.events.read({ tenantId: TENANT_A, runId });
      expect(events.filter((e) => e.type === "tool.result")).toHaveLength(3);
      expect(events.filter((e) => e.type === "done")).toHaveLength(1);
      await second.shutdown();
      await first.shutdown();
      await w.close();
    }, 40_000);
  });
}
