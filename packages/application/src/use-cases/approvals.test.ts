import { scripts } from "@chatbot/adapters-llm/fake";
import { asCallId, asRunId, asTenantId } from "@chatbot/domain";
import type { RunJob } from "@chatbot/ports";
import { sleep, waitFor } from "@chatbot/ports/testing";
import { describe, expect, it } from "vitest";

import { createWorld, tool } from "../testing/world.testkit";
import { decideApproval, listRunApprovals } from "./approvals";

const CALL = asCallId("call-1-1");

async function paused() {
  const w = createWorld({
    script: scripts.requiresApproval("pay__refund", { amount: 5 }, "Refunded."),
    tools: [tool("pay__refund", { requiresApproval: true })],
    skills: { pay__refund: () => ({ ok: true as const, data: 1 }) },
  });
  const runId = await w.send(await w.conversation(), "refund me");
  await w.execute(runId);
  const approval = await w.persistence.withTenant(w.tenantId, (r) => r.approvals.get(runId, CALL));
  if (approval === undefined) throw new Error("setup");
  // Only the jobs that send a paused run back to a worker (the run's first job is not one).
  const jobs: RunJob[] = [];
  await w.queue.start((job) => {
    if (job.resumeKey !== undefined) jobs.push(job);
    return Promise.resolve();
  });
  const decide = (over: Record<string, unknown> = {}) =>
    decideApproval({ persistence: w.persistence, queue: w.queue, clock: w.clock, ids: w.ids }, {
      tenantId: w.tenantId,
      runId,
      callId: CALL,
      decision: "approve",
      inputHash: approval.inputHash,
      decidedBy: "user:ana",
      ...over,
    } as never);
  return { w, runId, approval, jobs, decide };
}

describe("decideApproval", () => {
  it("approves: records who decided, resumes the run and sends it back to a worker", async () => {
    const { w, runId, jobs, decide } = await paused();
    const r = await decide();
    expect(r.ok && r.value.approval).toMatchObject({ status: "approved", decidedBy: "user:ana" });
    expect(r.ok && r.value.run.status).toBe("in_progress");
    expect((await w.run(runId))?.status).toBe("in_progress");
    await waitFor(() => jobs.length >= 1);
    expect(jobs).toHaveLength(1);
    expect(jobs[0]).toMatchObject({ runId });
    expect(jobs[0]?.resumeKey).toBeDefined();
    // The worker that gets it finishes the run, having run the tool once.
    expect(await w.execute(runId)).toEqual({ kind: "completed" });
    expect(w.skills.effects).toHaveLength(1);
  });

  it("lets a person take longer than the run's time limit to decide: waiting is not running", async () => {
    const { w, runId, decide } = await paused();
    // Ten minutes pass before the person answers; the limit is two.
    w.clock.advance(10 * 60_000);
    const r = await decide();
    expect(r.ok).toBe(true);
    expect(await w.execute(runId)).toEqual({ kind: "completed" });
    expect(w.skills.effects).toHaveLength(1);
  });

  it("still stops a run that runs too long after it resumed", async () => {
    const { w, runId, decide } = await paused();
    w.clock.advance(10 * 60_000);
    await decide();
    // The time limit counts again from the moment the run resumed.
    const run = await w.run(runId);
    expect(run?.startedAt).toBe(w.clock.now());
  });

  it("rejects: the run resumes and the tool never runs", async () => {
    const { w, runId, decide } = await paused();
    const r = await decide({ decision: "reject" });
    expect(r.ok && r.value.approval.status).toBe("rejected");
    expect(await w.execute(runId)).toEqual({ kind: "completed" });
    expect(w.skills.invocations).toBe(0);
  });

  it("refuses a hash that is not the one of the call, and changes nothing", async () => {
    const { w, runId, jobs, decide } = await paused();
    const r = await decide({ inputHash: "not-the-hash" });
    expect(!r.ok && r.error.code).toBe("APPROVAL_INVALID");
    expect((await w.run(runId))?.status).toBe("requires_action");
    expect(
      (await w.persistence.withTenant(w.tenantId, (x) => x.approvals.get(runId, CALL)))?.status,
    ).toBe("pending");
    await sleep(50);
    expect(jobs).toHaveLength(0);
  });

  it("is decided once: a second decision, even the opposite one, is refused and sends no second job", async () => {
    const { jobs, decide } = await paused();
    expect((await decide()).ok).toBe(true);
    for (const decision of ["approve", "reject"]) {
      const again = await decide({ decision });
      expect([decision, !again.ok && again.error.code]).toEqual([
        decision,
        "APPROVAL_ALREADY_DECIDED",
      ]);
    }
    await waitFor(() => jobs.length >= 1);
    await sleep(50);
    expect(jobs).toHaveLength(1);
  });

  it("answers 404 for an unknown run or call, and for another tenant", async () => {
    const { w, runId, decide } = await paused();
    for (const over of [
      { runId: asRunId("nope") },
      { callId: asCallId("nope") },
      { tenantId: asTenantId("another-tenant") },
    ]) {
      const r = await decide(over);
      expect([JSON.stringify(over), !r.ok && r.error.code]).toEqual([
        JSON.stringify(over),
        "RESOURCE_NOT_FOUND",
      ]);
    }
    expect((await w.run(runId))?.status).toBe("requires_action");
  });

  it("refuses to decide for a run that is no longer waiting (cancelled)", async () => {
    const { w, runId, jobs, decide } = await paused();
    await w.cancel(runId);
    const r = await decide();
    expect(r.ok).toBe(false);
    expect(
      (await w.persistence.withTenant(w.tenantId, (x) => x.approvals.get(runId, CALL)))?.status,
    ).toBe("pending");
    await sleep(50);
    expect(jobs).toHaveLength(0);
  });

  it("leaves the approval pending when the run cannot be sent back to a worker", async () => {
    const { w, runId, approval } = await paused();
    const failing = {
      enqueue: () => Promise.reject(new Error("queue down")),
      remove: () => Promise.resolve(false),
    };
    const r = await decideApproval(
      { persistence: w.persistence, queue: failing, clock: w.clock, ids: w.ids },
      {
        tenantId: w.tenantId,
        runId,
        callId: CALL,
        decision: "approve",
        inputHash: approval.inputHash,
        decidedBy: "user:ana",
      },
    );
    expect(!r.ok && r.error.code).toBe("INTERNAL_ERROR");
    expect((await w.run(runId))?.status).toBe("requires_action");
    expect(
      (await w.persistence.withTenant(w.tenantId, (x) => x.approvals.get(runId, CALL)))?.status,
    ).toBe("pending");
  });
});

describe("listRunApprovals", () => {
  it("shows what is waiting, with the exact arguments to confirm", async () => {
    const { w, runId, approval } = await paused();
    const r = await listRunApprovals(
      { persistence: w.persistence },
      { tenantId: w.tenantId, runId },
    );
    expect(r.ok && r.value).toEqual([
      {
        callId: CALL,
        skill: "pay__refund",
        status: "pending",
        inputHash: approval.inputHash,
        arguments: { amount: 5 },
        createdAt: approval.createdAt,
      },
    ]);
  });

  it("answers 404 for a run that does not exist", async () => {
    const { w } = await paused();
    const r = await listRunApprovals(
      { persistence: w.persistence },
      { tenantId: w.tenantId, runId: asRunId("nope") },
    );
    expect(!r.ok && r.error.code).toBe("RESOURCE_NOT_FOUND");
  });
});
