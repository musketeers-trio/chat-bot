import { scripts } from "@chatbot/adapters-llm";
import type { ToolDefinition } from "@chatbot/domain";

import type { Scenario } from "./run-scenario";

const tool = (name: string, extra: Partial<ToolDefinition> = {}): ToolDefinition => ({
  name,
  description: `${name} mock skill`,
  inputSchema: { type: "object" },
  ...extra,
});
const returns = (data: number) => () => ({ ok: true as const, data });

/** The F1 scenarios from run-lifecycle.md and testing.md. Skills are mocks, never real webhooks. */
export const F1_SCENARIOS: readonly Scenario[] = [
  {
    name: "plain answer",
    script: scripts.plainAnswer("Hello, how can I help?"),
    turns: ["hi"],
    expect: { status: "completed", toolCalls: [], finalTextIncludes: "how can I help" },
  },
  {
    name: "one tool",
    script: scripts.oneTool("crm__lookup", { id: 7 }, "Customer 7 is Ada."),
    tools: [tool("crm__lookup")],
    skills: { crm__lookup: returns(7) },
    turns: ["who is customer 7?"],
    expect: {
      status: "completed",
      toolCalls: ["crm__lookup"],
      finalTextIncludes: "Ada",
      eventTypesInclude: ["tool_call.ready", "tool.result"],
    },
  },
  {
    name: "chained tools",
    script: scripts.chainedTools(
      [
        { name: "crm__lookup", arguments: { id: 1 } },
        { name: "crm__orders", arguments: { id: 1 } },
        { name: "crm__notes", arguments: { id: 1 } },
      ],
      "All three checked.",
    ),
    tools: [tool("crm__lookup"), tool("crm__orders"), tool("crm__notes")],
    skills: { crm__lookup: returns(1), crm__orders: returns(2), crm__notes: returns(3) },
    turns: ["everything about customer 1"],
    expect: {
      status: "completed",
      toolCalls: ["crm__lookup", "crm__orders", "crm__notes"],
      finalTextIncludes: "All three",
    },
  },
  {
    name: "tool failure",
    script: scripts.toolThenRecover("crm__lookup", {}, "I could not reach the CRM."),
    tools: [tool("crm__lookup")],
    skills: {
      crm__lookup: () => ({
        ok: false as const,
        error: { code: "skill.error.timeout", message: "no answer" },
      }),
    },
    turns: ["look it up"],
    expect: {
      status: "completed",
      toolCalls: ["crm__lookup"],
      finalTextIncludes: "could not reach",
      eventTypesInclude: ["tool.error"],
    },
  },
  {
    name: "step limit",
    script: scripts.stepLimit("loop__again"),
    tools: [tool("loop__again")],
    skills: { loop__again: returns(1) },
    turns: ["loop forever"],
    expect: {
      status: "failed",
      errorCode: "RUN_LIMIT_EXCEEDED",
      toolCalls: Array.from({ length: 10 }, () => "loop__again"),
      eventTypesInclude: ["error", "run.failed", "done"],
    },
  },
  {
    name: "requires approval",
    script: scripts.requiresApproval("pay__refund", { amount: 5 }, "Refunded."),
    tools: [tool("pay__refund", { requiresApproval: true })],
    skills: { pay__refund: returns(1) },
    turns: ["refund me five"],
    expect: {
      status: "requires_action",
      toolCalls: [],
      eventTypesInclude: ["run.requires_action"],
    },
  },
  {
    name: "provider key invalid",
    script: scripts.providerError({ code: "LLM_KEY_INVALID", message: "bad key", fault: "tenant" }),
    turns: ["hi"],
    expect: { status: "failed", errorCode: "LLM_KEY_INVALID" },
  },
];
