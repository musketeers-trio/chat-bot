import type { Instant } from "../shared/time";

export interface RunLimits {
  readonly maxSteps: number;
  readonly timeoutMs: number;
  /** Total input plus output tokens for the run. Unset means no budget. */
  readonly tokenBudget?: number;
  readonly maxToolErrorsPerTool: number;
  readonly maxToolErrorsPerRun: number;
}

/** Proposals from run-lifecycle.md section 6, not yet decided. */
export const DEFAULT_RUN_LIMITS: RunLimits = {
  maxSteps: 10,
  timeoutMs: 120_000,
  maxToolErrorsPerTool: 3,
  maxToolErrorsPerRun: 6,
};

export type LimitName = "max_steps" | "timeout" | "token_budget";

export type StopDecision =
  | { readonly stop: false }
  | { readonly stop: true; readonly outcome: "cancelled" }
  | {
      readonly stop: true;
      readonly outcome: "failed";
      readonly code: "RUN_LIMIT_EXCEEDED";
      readonly limit: LimitName;
    };

export interface StopInput {
  readonly limits: RunLimits;
  readonly completedSteps: number;
  readonly startedAt: Instant;
  readonly now: Instant;
  readonly totalTokens: number;
  readonly cancelRequested: boolean;
}

const failedBy = (limit: LimitName): StopDecision => ({
  stop: true,
  outcome: "failed",
  code: "RUN_LIMIT_EXCEEDED",
  limit,
});

/** Checked before every step and between tool calls. Cancel wins over every limit. */
export function evaluateStopCondition(input: StopInput): StopDecision {
  if (input.cancelRequested) return { stop: true, outcome: "cancelled" };
  if (input.now - input.startedAt >= input.limits.timeoutMs) return failedBy("timeout");
  if (input.limits.tokenBudget !== undefined && input.totalTokens >= input.limits.tokenBudget) {
    return failedBy("token_budget");
  }
  if (input.completedSteps >= input.limits.maxSteps) return failedBy("max_steps");
  return { stop: false };
}

/** A bot may lower a limit but never exceed the global ceiling. */
export function capLimits(requested: Partial<RunLimits>, ceiling: RunLimits): RunLimits {
  const tokenBudget = pickBudget(requested.tokenBudget, ceiling.tokenBudget);
  const capped = {
    maxSteps: Math.min(requested.maxSteps ?? ceiling.maxSteps, ceiling.maxSteps),
    timeoutMs: Math.min(requested.timeoutMs ?? ceiling.timeoutMs, ceiling.timeoutMs),
    maxToolErrorsPerTool: Math.min(
      requested.maxToolErrorsPerTool ?? ceiling.maxToolErrorsPerTool,
      ceiling.maxToolErrorsPerTool,
    ),
    maxToolErrorsPerRun: Math.min(
      requested.maxToolErrorsPerRun ?? ceiling.maxToolErrorsPerRun,
      ceiling.maxToolErrorsPerRun,
    ),
  };
  return tokenBudget === undefined ? capped : { ...capped, tokenBudget };
}

function pickBudget(
  requested: number | undefined,
  ceiling: number | undefined,
): number | undefined {
  if (requested === undefined) return ceiling;
  if (ceiling === undefined) return requested;
  return Math.min(requested, ceiling);
}
