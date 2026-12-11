import {
  FakeLlmProvider,
  GeminiProvider,
  createByokResolver,
  scripts,
} from "@chatbot/adapters-llm";
import { NodeDigest } from "@chatbot/adapters-crypto";
import { createNoopTracer, createOtelMeter } from "@chatbot/adapters-observability";
import { MemoryEventBus, createCompanyOfRun } from "@chatbot/adapters-persistence";
import { MemoryRunQueue } from "@chatbot/adapters-queue";
import {
  createRunToolsResolver,
  createSkillExecutor,
  processRunJob,
  type ConsoleDeps,
  type RunEngineDeps,
} from "@chatbot/application";
import { DEFAULT_RUN_LIMITS, type RunConfiguration } from "@chatbot/domain";
import type {
  Clock,
  IdGenerator,
  LlmProvider,
  Logger,
  Persistence,
  RunConfigurationSource,
  SkillExecutor,
} from "@chatbot/ports";
import type { FastifyInstance } from "fastify";

import { buildApp, type ApiConfig } from "../app";
import type { ApiRuntimeConfig } from "../config";

/** Without accounts and a secrets key there are no skills: a call is a tool error, handed back as data. */
const noSkills: SkillExecutor = {
  execute: () =>
    Promise.resolve({
      ok: false,
      error: { code: "skill.error.http", message: "No skills are registered yet" },
    }),
};

export interface StandaloneDeps {
  readonly persistence: Persistence;
  readonly llm: LlmProvider;
  readonly model: string;
  readonly systemPrompt: string;
  readonly clock: Clock;
  readonly ids: IdGenerator;
  readonly logger: Logger;
  readonly config: ApiConfig;
  readonly console?: ConsoleDeps;
}

export interface StandaloneRuntime {
  readonly app: FastifyInstance;
  /** Stops the HTTP server, then lets the run in progress finish. */
  stop(): Promise<void>;
}

/**
 * The API and the worker in one process, for a single instance with no Redis: an in-memory
 * queue and event bus connect them. A message is still queued and answered by the run loop
 * outside the HTTP handler (ADR 0004); only the transport between the two halves is in memory.
 * A restart loses the jobs still waiting; the database keeps conversations and messages.
 */
export function createStandalone(deps: StandaloneDeps): StandaloneRuntime {
  const queue = new MemoryRunQueue({ maxAttempts: 3, backoffMs: 1_000 });
  const events = new MemoryEventBus();
  const configurations: RunConfigurationSource = {
    load: (botVersionId): Promise<RunConfiguration | undefined> =>
      Promise.resolve({
        botVersionId,
        systemPrompt: deps.systemPrompt,
        model: deps.model,
        tools: [],
      }),
  };
  // With accounts, each run uses its company's own provider key and its own skills.
  const companyOf =
    deps.console === undefined
      ? undefined
      : createCompanyOfRun({ persistence: deps.persistence, store: deps.console.store });
  const skillDeps = deps.console?.skills;
  const secrets = deps.console?.secrets;
  const engine: RunEngineDeps = {
    persistence: deps.persistence,
    llm: deps.llm,
    ...(deps.console === undefined || companyOf === undefined
      ? {}
      : {
          resolveLlm: createByokResolver({
            store: deps.console.store,
            companyOf,
            ...(secrets === undefined ? {} : { secrets }),
            platform: deps.llm,
          }),
        }),
    ...(companyOf === undefined || skillDeps === undefined || secrets === undefined
      ? {}
      : { resolveTools: createRunToolsResolver({ companyOf, registry: skillDeps.registry }) }),
    skills:
      companyOf === undefined || skillDeps === undefined || secrets === undefined
        ? noSkills
        : createSkillExecutor({
            persistence: deps.persistence,
            companyOf,
            registry: skillDeps.registry,
            secrets,
            invoker: skillDeps.invoker,
            clock: deps.clock,
          }),
    digest: new NodeDigest(),
    events,
    configurations,
    clock: deps.clock,
    ids: deps.ids,
    tracer: createNoopTracer("chatbot-standalone"),
    meter: createOtelMeter("chatbot-standalone"),
    logger: deps.logger,
    limits: DEFAULT_RUN_LIMITS,
  };
  void queue.start(processRunJob(engine));

  const app = buildApp({
    persistence: deps.persistence,
    queue,
    events,
    clock: deps.clock,
    ids: deps.ids,
    logger: deps.logger,
    config: deps.config,
    ...(deps.console === undefined ? {} : { console: deps.console }),
  });
  return {
    app,
    stop: async () => {
      await app.close();
      await queue.close();
    },
  };
}

export const llmFor = (
  llm: NonNullable<ApiRuntimeConfig["llm"]>,
): { provider: LlmProvider; model: string } =>
  llm.provider === "gemini"
    ? { provider: new GeminiProvider({ apiKey: llm.apiKey }), model: llm.model }
    : {
        provider: new FakeLlmProvider(scripts.plainAnswer("This is the fake model.")),
        model: "fake-model",
      };
