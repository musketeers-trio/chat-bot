import { PostgresPersistence, RedisEventBus, pgPool } from "@chatbot/adapters-persistence";
import { createLogger } from "@chatbot/adapters-observability";
import { BullRunQueue } from "@chatbot/adapters-queue";
import { asInstant } from "@chatbot/domain";
import { Redis } from "ioredis";
import { randomUUID } from "node:crypto";
import pg from "pg";

import { buildApp, type ApiDeps } from "../app";
import type { ApiRuntimeConfig } from "../config";

export interface ComposedApi {
  listen(): Promise<string>;
  /** Stops accepting requests, then closes Postgres and Redis. */
  stop(): Promise<void>;
}

/** The only place adapters are wired for the API process. It only enqueues: it never runs a model. */
export function composeApi(config: ApiRuntimeConfig): ComposedApi {
  const logger = createLogger({ level: config.logLevel });
  const pool = new pg.Pool({ connectionString: config.databaseUrl });
  const redis = new Redis(config.redisUrl);
  const queue = new BullRunQueue({ redisUrl: config.redisUrl });

  const deps: ApiDeps = {
    persistence: new PostgresPersistence(pgPool(pool)),
    queue,
    events: new RedisEventBus(redis),
    clock: { now: () => asInstant(Date.now()) },
    ids: { next: () => randomUUID() },
    logger,
    config: {
      apiKey: config.apiKey,
      tenantId: config.tenantId,
      botVersionId: config.botVersionId,
      corsOrigins: config.corsOrigins,
      sseHeartbeatMs: config.sseHeartbeatMs,
    },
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
