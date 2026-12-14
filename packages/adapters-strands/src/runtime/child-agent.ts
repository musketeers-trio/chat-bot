import type { RunId, TenantId, ToolDefinition } from "@chatbot/domain";
import type { LlmProvider, SkillExecutor } from "@chatbot/ports";
import { Agent, MemoryManager, SessionManager } from "@strands-agents/sdk";
import { FileMemoryStore } from "@strands-agents/sdk/vended-memory-stores/file-memory-store";

import { companyMemoryStore, companyStateTool } from "../company/company-tools";
import { LlmProviderModel } from "../model/llm-provider-model";
import { SkillBridge } from "../skills/skill-bridge";
import { PostgresStorage } from "../storage/postgres-storage";
import { prefixed } from "../storage/prefixed";
import type { SqlPool } from "../storage/sql";
import { requireApproval } from "./approvals";
import { restrictTools } from "./policy";

export interface ChildAgentDeps {
  readonly tenantId: TenantId;
  /** The tenant's own id for the person who is talking. Opaque: it only ever reaches the owner column. */
  readonly userId: string;
  readonly conversationId: string;
  readonly runId: RunId;
  /** Already resolved for this run: the one that holds the company's key (BYOK). */
  readonly llm: LlmProvider;
  readonly model: string;
  readonly systemPrompt?: string;
  readonly skills: SkillExecutor;
  readonly definitions: readonly ToolDefinition[];
  readonly pool: SqlPool;
  /** The role to switch to in every transaction. Omit to use `chatbot_app`. */
  readonly role?: string | null;
  /** Tools the company's policy denies for this run. Can only remove tools, never add. */
  readonly deniedTools?: readonly string[];
}

/**
 * One Strands agent for one end user of one company. It is rebuilt for every run and restored
 * from the session stored for that user, so no worker holds anything another worker needs.
 *
 * Everything it persists goes through a `PostgresStorage` scoped to this tenant and this user.
 */
export async function createChildAgent(deps: ChildAgentDeps) {
  const options = deps.role === undefined ? {} : { role: deps.role ?? undefined };
  const actor = { kind: "user", id: deps.userId } as const;
  // Two views of the same table: what this user owns, and what the company shares with everyone.
  // Row-level security makes the second one read-only for a user.
  const own = new PostgresStorage(
    deps.pool,
    { tenantId: deps.tenantId, actor, space: "own" },
    options,
  );
  const companyView = new PostgresStorage(
    deps.pool,
    { tenantId: deps.tenantId, actor, space: "company" },
    options,
  );

  const ownMemory = new FileMemoryStore({
    name: "user_memory",
    description: "What this person told us in earlier conversations",
    storage: own,
  });
  const memory = new MemoryManager({
    stores: [ownMemory, companyMemoryStore(companyView, false)],
    // Saving goes to the user's own memory only. The company's is not offered as a target.
    addToolConfig: { stores: [ownMemory] },
    // Memory is data: it reaches the model through the search tool as a tool result, not injected.
    injection: false,
  });

  const bridge = new SkillBridge({
    tenantId: deps.tenantId,
    runId: deps.runId,
    executor: deps.skills,
    definitions: deps.definitions,
    intents: prefixed(own, "intents"),
  });

  const agent = new Agent({
    id: "child",
    model: new LlmProviderModel({ provider: deps.llm, model: deps.model }),
    ...(deps.systemPrompt === undefined ? {} : { systemPrompt: deps.systemPrompt }),
    tools: [...bridge.tools, companyStateTool(companyView)],
    plugins: [memory],
    sessionManager: new SessionManager({
      sessionId: deps.conversationId,
      storage: own,
      saveLatestOn: "message",
    }),
    printer: false,
  });

  const gated = new Set(
    deps.definitions.filter((d) => d.requiresApproval === true).map((d) => d.name),
  );
  if (gated.size > 0) requireApproval(agent, (name) => gated.has(name));

  if (deps.deniedTools !== undefined && deps.deniedTools.length > 0) {
    restrictTools(agent, new Set(deps.deniedTools));
  }

  await agent.initialize();
  return { agent, bridge };
}
