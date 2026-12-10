import { describe, expect, it } from "vitest";

import { asInstant } from "../shared/time";
import { DEFAULT_RUN_LIMITS, capLimits, evaluateStopCondition } from "./limits";

const base = {
  limits: DEFAULT_RUN_LIMITS,
  completedSteps: 0,
  startedAt: asInstant(1_000),
  now: asInstant(1_000),
  totalTokens: 0,
  cancelRequested: false,
};

describe("run limits", () => {
  it("defaults are the documented proposals", () => {
    expect(DEFAULT_RUN_LIMITS.maxSteps).toBe(10);
    expect(DEFAULT_RUN_LIMITS.timeoutMs).toBe(120_000);
  });

  it("continues while every limit holds", () => {
    expect(evaluateStopCondition(base)).toEqual({ stop: false });
  });

  it("stops with max_steps when the step count reaches the limit", () => {
    expect(evaluateStopCondition({ ...base, completedSteps: 10 })).toEqual({
      stop: true,
      outcome: "failed",
      code: "RUN_LIMIT_EXCEEDED",
      limit: "max_steps",
    });
  });

  it("stops with timeout when the deadline passes", () => {
    const decision = evaluateStopCondition({ ...base, now: asInstant(1_000 + 120_000) });
    expect(decision).toMatchObject({ stop: true, limit: "timeout" });
  });

  it("stops with token_budget when a budget is set and spent", () => {
    const limits = { ...DEFAULT_RUN_LIMITS, tokenBudget: 100 };
    expect(evaluateStopCondition({ ...base, limits, totalTokens: 100 })).toMatchObject({
      stop: true,
      limit: "token_budget",
    });
    expect(evaluateStopCondition({ ...base, limits, totalTokens: 99 })).toEqual({ stop: false });
  });

  it("cancel wins over every limit", () => {
    expect(evaluateStopCondition({ ...base, cancelRequested: true, completedSteps: 99 })).toEqual({
      stop: true,
      outcome: "cancelled",
    });
  });

  it("capLimits never exceeds the global ceiling", () => {
    const ceiling = { ...DEFAULT_RUN_LIMITS, maxSteps: 5, timeoutMs: 60_000 };
    const capped = capLimits({ maxSteps: 50, timeoutMs: 10_000 }, ceiling);
    expect(capped.maxSteps).toBe(5);
    expect(capped.timeoutMs).toBe(10_000);
  });
});
