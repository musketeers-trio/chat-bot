import { FakeLlmProvider, type ScriptSelector } from "@chatbot/adapters-llm/fake";
import {
  DEFAULT_RUN_LIMITS,
  asBotVersionId,
  asConversationId,
  asEndUserId,
  asRunId,
  type Conversation,
  type Item,
  type Run,
  type RunConfiguration,
  type RunEvent,
  type RunId,
  type RunLimits,
  type Step,
  type ToolDefinition,
} from "@chatbot/domain";
import type { ClientEventLog, LlmProvider, LlmRequest, LlmStreamPart } from "@chatbot/ports";
import {
  FakeClock,
  FakeDigest,
  FakeSkillExecutor,
  InMemoryClientEventLog,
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

import { createActivityRecorder } from "../activity";
import type { RunEngineDeps } from "../run-engine/deps";
import { executeRun } from "../run-engine/execute-run";
import { cancelRun } from "../use-cases/cancel-run";
import { handleMessage } from "../use-cases/handle-message";
import { startConversation } from "../use-cases/start-conversation";

export const BOT_VERSION = asBotVersionId("bot-v1");

/** Counts model calls across worker "restarts" so a test can prove a step was not redone. */
class CountingLlm implements LlmProvider {
  calls = 0;
  readonly id = "counting-fake";

  constructor(private readonly inner: LlmProvider) {}

  capabilities(model: string) {
    return this.inner.capabilities(model);
  }

  stream(request: LlmRequest): AsyncIterable<LlmStreamPart> {
    this.calls += 1;
    return this.inner.stream(request);
  }
}

export interface WorldOptions {
  readonly script: ScriptSelector;
  readonly tools?: readonly ToolDefinition[];
  readonly skills?: Readonly<Record<string, SkillHandler>>;
  readonly limits?: Partial<RunLimits>;
  readonly ceiling?: RunLimits;
  readonly contextWindowTokens?: number;
  readonly systemPrompt?: string;
  /** Wraps the provider, for tests that act in the middle of a model stream. */
  readonly wrapLlm?: (inner: LlmProvider) => LlmProvider;
  /** Where the activity log goes. Defaults to an in-memory one, readable as `world.activity`. */
  readonly activityLog?: ClientEventLog;
}

export const tool = (name: string, extra: Partial<ToolDefinition> = {}): ToolDefinition => ({
  name,
  description: `${name} test tool`,
  inputSchema: { type: "object" },
  ...extra,
});

/** A complete in-memory platform: real engine and use cases, fakes for every port. */
export function createWorld(options: WorldOptions) {
  const clock = new FakeClock();
  const ids = new SequentialIdGenerator("id");
  const persistence = new InMemoryPersistence();
  const events = new InMemoryEventBus();
  const queue = new InMemoryRunQueue({ maxAttempts: 3 });
  const tracer = new RecordingTracer();
  const meter = new RecordingMeter();
  const logger = new RecordingLogger();
  const activityLog = options.activityLog ?? new InMemoryClientEventLog();
  // Its own id sequence, so recording never shifts the ids the other tests assert on.
  const activity = createActivityRecorder({
    log: activityLog,
    persistence,
    clock,
    ids: new SequentialIdGenerator("evt"),
    logger,
  });
  const skills = new FakeSkillExecutor(options.skills ?? {});
  const configurations = new InMemoryRunConfigurationSource();
  const configuration: RunConfiguration = {
    botVersionId: BOT_VERSION,
    systemPrompt: options.systemPrompt ?? "You are a test bot.",
    model: "fake-model",
    tools: options.tools ?? [],
    ...(options.limits === undefined ? {} : { limits: options.limits }),
  };
  configurations.set(configuration);

  const llms: CountingLlm[] = [];
  /** A worker process: new model client, same shared infrastructure. */
  const newWorker = (): RunEngineDeps => {
    const base = new FakeLlmProvider(options.script, {
      capabilities: { contextWindowTokens: options.contextWindowTokens ?? 8_000 },
    });
    const llm = new CountingLlm(options.wrapLlm === undefined ? base : options.wrapLlm(base));
    llms.push(llm);
    return {
      persistence,
      llm,
      skills,
      digest: new FakeDigest(),
      events,
      configurations,
      clock,
      ids,
      tracer,
      meter,
      logger,
      activity,
      limits: options.ceiling ?? DEFAULT_RUN_LIMITS,
    };
  };
  const deps = newWorker();

  const tenantId = TENANT_A;
  return {
    clock,
    ids,
    persistence,
    events,
    queue,
    tracer,
    meter,
    logger,
    /** The activity log the engine and the use cases write to. */
    activity: activityLog,
    skills,
    configuration,
    configurations,
    deps,
    tenantId,
    newWorker,
    get llmCalls(): number {
      return llms.reduce((sum, llm) => sum + llm.calls, 0);
    },

    async conversation(endUserId?: string): Promise<Conversation> {
      const result = await startConversation(
        { persistence, clock, ids },
        {
          tenantId,
          botVersionId: BOT_VERSION,
          ...(endUserId === undefined ? {} : { endUserId: asEndUserId(endUserId) }),
        },
      );
      if (!result.ok) throw new Error(result.error.message);
      return result.value;
    },

    /** Sends a message and returns the queued run id. */
    async send(conversation: Conversation, text: string): Promise<RunId> {
      const result = await handleMessage(
        { persistence, queue, clock, ids, activity },
        { tenantId, conversationId: conversation.id, text },
      );
      if (!result.ok) throw new Error(result.error.message);
      return result.value.runId;
    },

    /** Runs the job in the given worker (default: the main one). */
    execute: (runId: RunId, worker: RunEngineDeps = deps) =>
      executeRun(worker, { tenantId, runId }),

    cancel: (runId: RunId) =>
      cancelRun({ persistence, queue, events, clock, activity }, { tenantId, runId }),

    run: (runId: RunId): Promise<Run | undefined> =>
      persistence.withTenant(tenantId, (r) => r.runs.get(runId)),
    steps: (runId: RunId): Promise<readonly Step[]> =>
      persistence.withTenant(tenantId, (r) => r.steps.list(runId)),
    items: (conversation: Conversation): Promise<readonly Item[]> =>
      persistence.withTenant(tenantId, (r) => r.items.list(conversation.id)),
    eventsOf: (runId: RunId): Promise<readonly RunEvent[]> => events.read({ tenantId, runId }),
  };
}

export type World = ReturnType<typeof createWorld>;

export const ids = { conversation: asConversationId, run: asRunId };
