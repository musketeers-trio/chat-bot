import { describe, expect, it } from "vitest";

import {
  RUN_EVENTS,
  RUN_STATUSES,
  RUN_TRANSITIONS,
  isTerminalStatus,
  transitionRun,
  type RunStatus,
  type RunTransitionEvent,
} from "./state-machine";

// The legal transitions from ai/app-logic/run-lifecycle.md section 5, written out independently
// of the implementation table so the test is a second statement of the rule.
const LEGAL: readonly [RunStatus, RunTransitionEvent, RunStatus][] = [
  ["queued", "take", "in_progress"],
  ["queued", "cancel", "cancelled"],
  ["in_progress", "require_action", "requires_action"],
  ["in_progress", "complete", "completed"],
  ["in_progress", "fail", "failed"],
  ["in_progress", "cancel", "cancelled"],
  ["requires_action", "resume", "in_progress"],
  ["requires_action", "cancel", "cancelled"],
  ["requires_action", "fail", "failed"],
];

describe("run state machine", () => {
  it.each(LEGAL)("%s --%s--> %s is legal", (from, event, to) => {
    expect(transitionRun(from, event)).toEqual({ ok: true, value: to });
  });

  it("rejects every other (state, event) pair with an error value and never throws", () => {
    const legal = new Set(LEGAL.map(([from, event]) => `${from}/${event}`));
    let illegalChecked = 0;
    for (const from of RUN_STATUSES) {
      for (const event of RUN_EVENTS) {
        if (legal.has(`${from}/${event}`)) continue;
        const result = transitionRun(from, event);
        expect(result.ok).toBe(false);
        if (!result.ok) {
          expect(result.error.code).toBe("INVALID_STATE_TRANSITION");
          expect(result.error.fault).toBe("platform");
          expect(result.error.details).toEqual({ from, event });
        }
        illegalChecked += 1;
      }
    }
    expect(illegalChecked).toBe(RUN_STATUSES.length * RUN_EVENTS.length - LEGAL.length);
  });

  it("terminal states have no outgoing transitions", () => {
    for (const status of RUN_STATUSES.filter(isTerminalStatus)) {
      expect(Object.keys(RUN_TRANSITIONS[status])).toEqual([]);
    }
    expect(RUN_STATUSES.filter(isTerminalStatus)).toEqual(["completed", "failed", "cancelled"]);
  });
});
