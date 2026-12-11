import { FakeLlmProvider, type ScriptSelector } from "@chatbot/adapters-llm";
import {
  executeRun,
  handleMessage,
  startConversation,
  type RunEngineDeps,
} from "@chatbot/application";
import {
  DEFAULT_RUN_LIMITS,
  asBotVersionId,
  type ErrorCode,
  type Run,
  type RunLimits,
  type RunStatus,
  type ToolDefinition,
} from "@chatbot/domain";
import {
  FakeClock,
  FakeDigest,
  FakeSkillExecutor,
  InMemoryEventBus,
  InMemoryPersistence,
  InMemoryRunConfigurationSource,
  InMemoryRunQueue,
  RecordingLogger,
  RecordingMeter,
  RecordingTracer,
  SequentialIdGenerator,
  TENANT_A,
  type SkillHandler,
} from "@chatbot/ports/testing";

const BOT_VERSION = asBotVersionId("bot-v1");
const MODEL = "fake-model";

/** What the conversation must look like at the end. The path the agent took is not graded. */
export interface EndState {
  readonly status: RunStatus;
  readonly errorCode?: ErrorCode;
  /** Skills actually executed, in order. */
  readonly toolCalls?: readonly string[];
  readonly finalTextIncludes?: string;
  readonly eventTypesInclude?: readonly string[];
}

export interface Scenario {
  readonly name: string;
  readonly script: ScriptSelector;
  /** One entry per user turn. The last turn's run is graded. */
  readonly turns: readonly string[];
  readonly tools?: readonly ToolDefinition[];
  readonly skills?: Readonly<Record<string, SkillHandler>>;
  readonly limits?: Partial<RunLimits>;
  readonly expect: EndState;
}

export interface ScenarioResult {
  readonly name: string;
  readonly passed: boolean;
  readonly failures: readonly string[];
  readonly botVersionId: string;
  readonly model: string;
  readonly status: RunStatus | "unknown";
}

export interface ScenarioSummary {
  readonly total: number;
  readonly passed: number;
  readonly failed: number;
  readonly results: readonly ScenarioResult[];
}

/** Runs a scenario through the real engine and use cases with the fake LLM and in-memory ports. */
export async function runScenario(scenario: Scenario): Promise<ScenarioResult> {
  const clock = new FakeClock();
  const ids = new SequentialIdGenerator("id");
  const persistence = new InMemoryPersistence();
  const events = new InMemoryEventBus();
  const queue = new InMemoryRunQueue();
  const skills = new FakeSkillExecutor(scenario.skills ?? {});
  const configurations = new InMemoryRunConfigurationSource();
  configurations.set({
    botVersionId: BOT_VERSION,
    systemPrompt: "You are an evaluated bot.",
    model: MODEL,
    tools: scenario.tools ?? [],
    ...(scenario.limits === undefined ? {} : { limits: scenario.limits }),
  });
  const tracer = new RecordingTracer();
  const deps: RunEngineDeps = {
    persistence,
    llm: new FakeLlmProvider(scenario.script),
    skills,
    digest: new FakeDigest(),
    events,
    configurations,
    clock,
    ids,
    tracer,
    meter: new RecordingMeter(),
    logger: new RecordingLogger(),
    limits: DEFAULT_RUN_LIMITS,
  };
  const tenantId = TENANT_A;
  const failures: string[] = [];
  const base = { botVersionId: BOT_VERSION, model: MODEL, name: scenario.name };

  const started = await startConversation(
    { persistence, clock, ids },
    { tenantId, botVersionId: BOT_VERSION },
  );
  if (!started.ok)
    return { ...base, passed: false, failures: [started.error.message], status: "unknown" };

  let last: Run | undefined;
  for (const text of scenario.turns) {
    const sent = await handleMessage(
      { persistence, queue, clock, ids },
      { tenantId, conversationId: started.value.id, text },
    );
    if (!sent.ok)
      return { ...base, passed: false, failures: [sent.error.message], status: "unknown" };
    await executeRun(deps, { tenantId, runId: sent.value.runId });
    last = await persistence.withTenant(tenantId, (r) => r.runs.get(sent.value.runId));
  }
  if (last === undefined)
    return { ...base, passed: false, failures: ["scenario has no turns"], status: "unknown" };

  const expected = scenario.expect;
  if (last.status !== expected.status) {
    failures.push(`expected status ${expected.status} but the run is ${last.status}`);
  }
  if (expected.errorCode !== undefined && last.error?.code !== expected.errorCode) {
    failures.push(`expected error ${expected.errorCode} but got ${last.error?.code ?? "none"}`);
  }
  if (expected.toolCalls !== undefined) {
    const called = skills.effects.map((c) => c.skill);
    if (JSON.stringify(called) !== JSON.stringify(expected.toolCalls)) {
      failures.push(
        `expected tool calls [${expected.toolCalls.join(", ")}] but got [${called.join(", ")}]`,
      );
    }
  }
  if (expected.finalTextIncludes !== undefined) {
    const items = await persistence.withTenant(tenantId, (r) => r.items.list(started.value.id));
    const answer = items.filter((i) => i.type === "assistant_message").at(-1);
    const text = answer?.type === "assistant_message" ? JSON.stringify(answer.parts) : "";
    if (!text.includes(expected.finalTextIncludes)) {
      failures.push(`final answer does not include "${expected.finalTextIncludes}"`);
    }
  }
  const emitted = (await events.read({ tenantId, runId: last.id })).map((e) => e.type as string);
  for (const type of expected.eventTypesInclude ?? []) {
    if (!emitted.includes(type)) failures.push(`event ${type} was not emitted`);
  }
  // Every run is measured: one invoke_agent span, and a trace per run.
  if (tracer.ofKind("invoke_agent").length === 0)
    failures.push("no invoke_agent span was recorded");

  return { ...base, passed: failures.length === 0, failures, status: last.status };
}

export async function runScenarios(scenarios: readonly Scenario[]): Promise<ScenarioSummary> {
  const results: ScenarioResult[] = [];
  for (const scenario of scenarios) results.push(await runScenario(scenario));
  const passed = results.filter((r) => r.passed).length;
  return { total: results.length, passed, failed: results.length - passed, results };
}
