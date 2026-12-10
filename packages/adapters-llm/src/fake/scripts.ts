import type { LlmFailure } from "@chatbot/ports";

import type { FakeScript, FakeToolCall } from "./fake-llm-provider";

/** The scenarios F1 must cover (run-lifecycle.md, testing.md section 4). */
export const scripts = {
  /** The model answers at once. */
  plainAnswer: (text: string): FakeScript => [{ text }],

  /** One tool call, then an answer that uses its result. */
  oneTool: (name: string, args: FakeToolCall["arguments"], answer: string): FakeScript => [
    { toolCalls: [{ name, arguments: args }] },
    { text: answer },
  ],

  /** Several tool calls in sequence, one per step, then the answer. */
  chainedTools: (calls: readonly FakeToolCall[], answer: string): FakeScript => [
    ...calls.map((call) => ({ toolCalls: [call] })),
    { text: answer },
  ],

  /** Several tool calls in one step, then the answer. */
  parallelTools: (calls: readonly FakeToolCall[], answer: string): FakeScript => [
    { toolCalls: calls },
    { text: answer },
  ],

  /** Like `oneTool`, for a skill that fails: the model apologises once it sees the tool error. */
  toolThenRecover: (
    name: string,
    args: FakeToolCall["arguments"],
    recovery: string,
  ): FakeScript => [{ toolCalls: [{ name, arguments: args }] }, { text: recovery }],

  /** Calls the tool on every step, forever. The run must stop at `maxSteps`. */
  stepLimit: (name: string): FakeScript => [{ toolCalls: [{ name, arguments: {} }] }],

  /** Calls a tool that the bot marks as needing approval. */
  requiresApproval: (name: string, args: FakeToolCall["arguments"], answer: string): FakeScript => [
    { toolCalls: [{ name, arguments: args }] },
    { text: answer },
  ],

  /** The provider fails, for example with a tenant key problem. */
  providerError: (error: LlmFailure): FakeScript => [{ error }],
} as const;
