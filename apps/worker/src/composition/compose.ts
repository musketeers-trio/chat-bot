import { AesGcmSecretBox, NodeDigest } from "@chatbot/adapters-crypto";
import { SafeEgressClient, StandardWebhookSigner } from "@chatbot/adapters-egress";
import {
  FakeLlmProvider,
  GeminiProvider,
  createByokResolver,
  scripts,
} from "@chatbot/adapters-llm";
import {
  PostgresClientEventLog,
  PostgresConsoleStore,
  PostgresMcpServerRegistry,
  PostgresPersistence,
  PostgresSkillRegistry,
  RedisEventBus,
  createCompanyOfRun,
  pgPool,
} from "@chatbot/adapters-persistence";
import {
  HttpSkillExecutor,
  HttpSkillInvoker,
  McpHttpClient,
  McpSkillInvoker,
  RoutingSkillInvoker,
  createRunTools,
} from "@chatbot/adapters-skills";
import { BullRunQueue } from "@chatbot/adapters-queue";
import {
  createLogger,
  createNoopTracer,
  createOtelMeter,
  startTelemetry,
} from "@chatbot/adapters-observability";
import { createActivityRecorder, type RunEngineDeps } from "@chatbot/application";
import { DEFAULT_RUN_LIMITS, asInstant, type RunConfiguration } from "@chatbot/domain";
import type { RunConfigurationSource, SkillExecutor } from "@chatbot/ports";
import { Redis } from "ioredis";
import { randomUUID } from "node:crypto";
import pg from "pg";

import type { WorkerConfig } from "../config";
import { createRunProcessor, createStrandsRunProcessor } from "../processors";

/** Without a secrets key there are no skills: every call is a tool error, handed to the model as data. */
const noSkills: SkillExecutor = {
  execute: () =>
    Promise.resolve({
      ok: false,
      error: { code: "skill.error.http", message: "No skills are registered yet" },
    }),
};

/** MVP stand-in for the pinned bot version, which F6 will load from the database. */
const staticConfiguration = (config: WorkerConfig): RunConfigurationSource => ({
  load: (botVersionId): Promise<RunConfiguration | undefined> =>
    Promise.resolve({
      botVersionId,
      systemPrompt: config.systemPrompt,
      model: config.llm.provider === "gemini" ? config.llm.model : "fake-model",
      tools: [],
    }),
});

export interface ComposedWorker {
  start(): Promise<void>;
  /** Graceful: stop taking jobs, finish the current one, flush telemetry, close connections. */
  stop(): Promise<void>;
}

/** The only place adapters are wired for the worker process. Real model providers arrive in F2. */
export function composeWorker(config: WorkerConfig): ComposedWorker {
  const telemetry =
    config.otelEndpoint === undefined
      ? undefined
      : startTelemetry({ serviceName: config.otelServiceName, otlpEndpoint: config.otelEndpoint });
  const logger = createLogger({ level: config.logLevel });
  const pool = new pg.Pool({ connectionString: config.databaseUrl });
  const redis = new Redis(config.redisUrl);
  const queue = new BullRunQueue({ redisUrl: config.redisUrl, concurrency: config.concurrency });

  const persistence = new PostgresPersistence(pgPool(pool));
  const consoleStore = new PostgresConsoleStore(pgPool(pool));
  const platformLlm =
    config.llm.provider === "gemini"
      ? new GeminiProvider({ apiKey: config.llm.apiKey })
      : new FakeLlmProvider(scripts.plainAnswer("This is the fake model."));

  const secrets =
    config.secretsKek === undefined ? undefined : new AesGcmSecretBox(config.secretsKek);
  const companyOf = createCompanyOfRun({ persistence, store: consoleStore });
  const skillRegistry = new PostgresSkillRegistry(pgPool(pool));
  const clock = { now: () => asInstant(Date.now()) };
  const egress = new SafeEgressClient({ allowLocal: config.egressAllowLocal });
  // The company's own skills. Their secrets are sealed, so without the key none can be called.
  const skills =
    secrets === undefined
      ? undefined
      : {
          skills: new HttpSkillExecutor({
            persistence,
            companyOf,
            registry: skillRegistry,
            secrets,
            clock,
            mcpServers: new PostgresMcpServerRegistry(pgPool(pool)),
            invoker: new RoutingSkillInvoker({
              http: new HttpSkillInvoker({ egress, signer: new StandardWebhookSigner(), clock }),
              mcp: new McpSkillInvoker({ client: new McpHttpClient({ egress }), clock }),
            }),
          }),
          resolveTools: createRunTools({ companyOf, registry: skillRegistry, apps: consoleStore }),
        };

  const ids = { next: () => randomUUID() };
  const engine: RunEngineDeps = {
    persistence,
    activity: createActivityRecorder({
      log: new PostgresClientEventLog(pgPool(pool)),
      persistence,
      clock,
      ids,
      logger,
    }),
    llm: platformLlm,
    // Each run uses its company's own provider key when it has one (same rule as the API).
    resolveLlm: createByokResolver({
      store: consoleStore,
      ...(secrets === undefined ? {} : { secrets }),
      platform: platformLlm,
      companyOf,
    }),
    ...(skills ?? { skills: noSkills }),
    digest: new NodeDigest(),
    events: new RedisEventBus(redis),
    configurations: staticConfiguration(config),
    clock,
    ids,
    tracer: telemetry?.tracer ?? createNoopTracer(config.otelServiceName),
    meter: createOtelMeter(config.otelServiceName),
    logger,
    limits: DEFAULT_RUN_LIMITS,
  };

  return {
    start: () => {
      const legacy = createRunProcessor(engine);
      // The durable engine stays the default and the fallback; Strands only takes what it supports.
      logger.info("worker.engine", {
        engine: config.agentEngine,
        tenants: config.strandsTenantIds.length === 0 ? "all" : config.strandsTenantIds.length,
      });
      return queue.start(
        config.agentEngine === "strands"
          ? createStrandsRunProcessor({
              engine,
              pool: pgPool(pool),
              legacy,
              tenants: new Set(config.strandsTenantIds),
            })
          : legacy,
      );
    },
    stop: async () => {
      await queue.shutdown();
      await telemetry?.shutdown();
      await redis.quit();
      await pool.end();
    },
  };
}
