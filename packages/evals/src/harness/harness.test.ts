import { scripts } from "@chatbot/adapters-llm";
import { describe, expect, it } from "vitest";

import { runScenario, runScenarios, type Scenario } from "./run-scenario";
import { F1_SCENARIOS } from "./scenarios";

describe("eval harness (F1 scenarios against the real engine and the fake LLM)", () => {
  it.each(F1_SCENARIOS.map((s) => [s.name, s] as const))("%s", async (_name, scenario) => {
    const result = await runScenario(scenario);
    expect(result.failures).toEqual([]);
    expect(result.passed).toBe(true);
  });

  it("covers every scenario F1 must cover", () => {
    expect(F1_SCENARIOS.map((s) => s.name)).toEqual(
      expect.arrayContaining([
        "plain answer",
        "one tool",
        "chained tools",
        "tool failure",
        "step limit",
        "requires approval",
      ]),
    );
  });

  it("records the bot version and model with every result", async () => {
    const first = F1_SCENARIOS.find((s) => s.name === "plain answer");
    if (first === undefined) throw new Error("missing scenario");
    const result = await runScenario(first);
    expect(result.botVersionId).toBe("bot-v1");
    expect(result.model).toBe("fake-model");
  });

  it("grades the end state and reports each unmet expectation", async () => {
    const wrong: Scenario = {
      name: "wrong expectations",
      script: scripts.plainAnswer("hello"),
      turns: ["hi"],
      expect: { status: "failed", toolCalls: ["crm__lookup"], finalTextIncludes: "goodbye" },
    };
    const result = await runScenario(wrong);
    expect(result.passed).toBe(false);
    expect(result.failures).toHaveLength(3);
  });

  it("summarises a batch", async () => {
    const summary = await runScenarios(F1_SCENARIOS);
    expect(summary.total).toBe(F1_SCENARIOS.length);
    expect(summary.failed).toBe(0);
  });
});
