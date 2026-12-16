import { createProviderProbe } from "@chatbot/adapters-llm";
import { createLogger } from "@chatbot/adapters-observability";
import {
  AesGcmSecretBox,
  NodeApiKeyMinter,
  NodeEndUserTokenMinter,
  ScryptPasswordHasher,
} from "@chatbot/adapters-crypto";
import {
  SafeEgressClient,
  StandardWebhookSigner,
  NodeSigningSecretGenerator,
} from "@chatbot/adapters-egress";
import {
  HttpSkillInvoker,
  McpHttpClient,
  McpSkillInvoker,
  RoutingSkillInvoker,
} from "@chatbot/adapters-skills";
import {
  PostgresClientEventLog,
  PostgresConsoleStore,
  PostgresMcpServerRegistry,
  PostgresProviderCatalog,
  PostgresPersistence,
  PostgresSkillRegistry,
  RedisEventBus,
  pgPool,
} from "@chatbot/adapters-persistence";
import { BullRunQueue } from "@chatbot/adapters-queue";
import { createActivityRecorder, type ConsoleDeps } from "@chatbot/application";
import { asInstant } from "@chatbot/domain";
import { Redis } from "ioredis";
import { randomUUID } from "node:crypto";
import pg from "pg";

import { buildApp, type ApiDeps } from "../app";
import type { ApiRuntimeConfig } from "../config";
import { createStandalone, llmFor } from "./standalone";

export interface ComposedApi {
  listen(): Promise<string>;
  /** Stops accepting requests, then closes Postgres (and Redis in `api` mode). */
  stop(): Promise<void>;
}

const clock = { now: () => asInstant(Date.now()) };
const ids = { next: () => randomUUID() };

/** The only place adapters are wired for this process. */
export function composeApi(config: ApiRuntimeConfig): ComposedApi {
  return config.mode === "standalone" ? composeStandalone(config) : composeApiOnly(config);
}

/** Accounts, companies and keys live in the same database as the conversations. */
export const consoleDeps = (
  pool: pg.Pool,
  secretsKek?: string,
  egressAllowLocal = false,
): ConsoleDeps => {
  const egress = new SafeEgressClient({ allowLocal: egressAllowLocal });
  const mcpClient = new McpHttpClient({ egress });
  const registry = new PostgresSkillRegistry(pgPool(pool));
  return {
    store: new PostgresConsoleStore(pgPool(pool)),
    activityLog: new PostgresClientEventLog(pgPool(pool)),
    persistence: new PostgresPersistence(pgPool(pool)),
    hasher: new ScryptPasswordHasher(),
    minter: new NodeApiKeyMinter(),
    endUserMinter: new NodeEndUserTokenMinter(),
    allowLocalOrigins: egressAllowLocal,
    clock,
    ids,
    ...(secretsKek === undefined ? {} : { secrets: new AesGcmSecretBox(secretsKek) }),
    providers: new PostgresProviderCatalog(pgPool(pool)),
    probe: createProviderProbe(),
    skills: {
      registry,
      secretGenerator: new NodeSigningSecretGenerator(),
      allowLocalUrls: egressAllowLocal,
      // One invoker for every kind: `mcp` skills go to the MCP client, the rest are signed HTTP.
      invoker: new RoutingSkillInvoker({
        http: new HttpSkillInvoker({ egress, signer: new StandardWebhookSigner(), clock }),
        mcp: new McpSkillInvoker({ client: mcpClient, clock }),
      }),
      mcpServers: new PostgresMcpServerRegistry(pgPool(pool)),
      mcpTools: mcpClient,
    },
  };
};

const apiConfig = (config: ApiRuntimeConfig) => ({
  apiKey: config.apiKey,
  tenantId: config.tenantId,
  botVersionId: config.botVersionId,
  corsOrigins: config.corsOrigins,
  sseHeartbeatMs: config.sseHeartbeatMs,
});

/** One process, no Redis: the HTTP API and the run loop together (see `createStandalone`). */
function composeStandalone(config: ApiRuntimeConfig): ComposedApi {
  if (config.llm === undefined) throw new Error("standalone mode needs the model settings");
  const logger = createLogger({ level: config.logLevel });
  const pool = new pg.Pool({ connectionString: config.databaseUrl });
  const { provider, model } = llmFor(config.llm);
  const runtime = createStandalone({
    persistence: new PostgresPersistence(pgPool(pool)),
    llm: provider,
    model,
    systemPrompt: config.systemPrompt,
    clock,
    ids,
    logger,
    config: apiConfig(config),
    console: consoleDeps(pool, config.secretsKek, config.egressAllowLocal),
    activityLog: new PostgresClientEventLog(pgPool(pool)),
  });
  return {
    listen: () => runtime.app.listen({ host: config.host, port: config.port }),
    stop: async () => {
      await runtime.stop();
      await pool.end();
    },
  };
}

/** HTTP API only. It enqueues; a separate worker process runs the model. */
function composeApiOnly(config: ApiRuntimeConfig): ComposedApi {
  if (config.redisUrl === undefined) throw new Error("api mode needs REDIS_URL");
  const logger = createLogger({ level: config.logLevel });
  const pool = new pg.Pool({ connectionString: config.databaseUrl });
  const redis = new Redis(config.redisUrl);
  const queue = new BullRunQueue({ redisUrl: config.redisUrl });

  const persistence = new PostgresPersistence(pgPool(pool));
  const deps: ApiDeps = {
    persistence,
    queue,
    events: new RedisEventBus(redis),
    clock,
    ids,
    logger,
    config: apiConfig(config),
    console: consoleDeps(pool, config.secretsKek, config.egressAllowLocal),
    activity: createActivityRecorder({
      log: new PostgresClientEventLog(pgPool(pool)),
      persistence,
      clock,
      ids,
      logger,
    }),
  };
  const app = buildApp(deps);

  return {
    listen: () => app.listen({ host: config.host, port: config.port }),
    stop: async () => {
      await app.close();
      await queue.shutdown();
      await redis.quit();
      await pool.end();
    },
  };
}
