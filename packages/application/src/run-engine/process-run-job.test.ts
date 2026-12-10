import { scripts } from "@chatbot/adapters-llm/fake";
import { describe, expect, it } from "vitest";

import { createWorld } from "../testing/world.testkit";
import { processRunJob } from "./process-run-job";

describe("processRunJob", () => {
  it("rethrows an infrastructure failure so the queue retries, until the last attempt", async () => {
    const w = createWorld({ script: scripts.plainAnswer("hi") });
    const runId = await w.send(await w.conversation(), "hi");
    const broken = {
      ...w.deps,
      configurations: { load: () => Promise.reject(new Error("db down")) },
    };
    const handler = processRunJob(broken);
    await expect(
      handler(
        { tenantId: w.tenantId, runId },
        { attempt: 1, maxAttempts: 3, isLastAttempt: false },
      ),
    ).rejects.toThrow("db down");
    expect((await w.run(runId))?.status).toBe("in_progress");

    await handler(
      { tenantId: w.tenantId, runId },
      { attempt: 3, maxAttempts: 3, isLastAttempt: true },
    );
    const run = await w.run(runId);
    expect(run?.status).toBe("failed");
    expect(run?.error).toMatchObject({ code: "INTERNAL_ERROR", fault: "platform" });
    expect((await w.eventsOf(runId)).slice(-3).map((e) => e.type)).toEqual([
      "error",
      "run.failed",
      "done",
    ]);
  });

  it("fails a run that never started when its job runs out of attempts", async () => {
    const w = createWorld({ script: scripts.plainAnswer("hi") });
    const runId = await w.send(await w.conversation(), "hi");
    const handler = processRunJob({
      ...w.deps,
      configurations: { load: () => Promise.reject(new Error("db down")) },
    });
    await handler(
      { tenantId: w.tenantId, runId },
      { attempt: 3, maxAttempts: 3, isLastAttempt: true },
    );
    expect((await w.run(runId))?.status).toBe("failed");
  });
});
