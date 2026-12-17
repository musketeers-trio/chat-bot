import { argumentProblems, missingSkillMessage } from "@chatbot/domain";
import type { Run } from "@chatbot/domain";
import type {
  Clock,
  CompanyOfRun,
  McpServerRegistry,
  Persistence,
  SecretBox,
  SkillCall,
  SkillExecutor,
  SkillInvocation,
  SkillInvoker,
  SkillOutcome,
  SkillRecord,
  SkillRegistry,
} from "@chatbot/ports";

export interface HttpSkillExecutorDeps {
  readonly persistence: Persistence;
  readonly companyOf: CompanyOfRun;
  readonly registry: SkillRegistry;
  /** Opens the skills' sealed signing secrets. The skill id is the associated data. */
  readonly secrets: SecretBox;
  readonly invoker: SkillInvoker;
  /**
   * Tells whether the person's credential has expired. Without it a credential is never used: a
   * skill that acts as the person then answers that the session is missing.
   */
  readonly clock?: Clock;
  /** The companies' MCP servers. Without it an `mcp` skill is unknown (never called). */
  readonly mcpServers?: McpServerRegistry;
}

const unknownSkill = (name: string): SkillOutcome => ({
  ok: false,
  error: { code: "skill.error.unknown", message: missingSkillMessage(name) },
});

/**
 * Runs a tool call the model made against the company's own skill.
 *
 * Whose skill it is comes from the run, never from the model. A problem the model can fix (bad
 * arguments, an unknown name) is returned as data; a problem of ours (a lost run, a secret that
 * cannot be opened) throws, so the job is retried and the model never sees it.
 */
export class HttpSkillExecutor implements SkillExecutor {
  constructor(private readonly deps: HttpSkillExecutorDeps) {}

  async execute(call: SkillCall): Promise<SkillOutcome> {
    const run = await this.deps.persistence.withTenant(call.tenantId, (r) =>
      r.runs.get(call.runId),
    );
    if (run === undefined) throw new Error("The run of a skill call could not be found");

    const owner = await this.deps.companyOf(run);
    const skill =
      owner === undefined
        ? undefined
        : await this.deps.registry.findBySlug(owner.companyId, call.skill);
    if (skill?.enabled !== true) return unknownSkill(call.skill);
    // In a thread opened for one app, the skills of the company's other apps do not exist.
    if (owner?.appId !== undefined && skill.appId !== owner.appId) return unknownSkill(call.skill);

    const problems = argumentProblems(skill.inputSchema, call.arguments);
    if (problems.length > 0) {
      return {
        ok: false,
        error: {
          code: "skill.error.schema",
          message: `The arguments for "${skill.slug}" do not fit its schema: ${problems.join("; ")}`,
          details: { direction: "input", problems },
        },
      };
    }

    // The run engine pauses for the person's confirmation and says so with `approved`. A skill that
    // needs it never runs without that, even if its definition changed after the run began.
    if (skill.confirm && call.approved !== true) {
      return {
        ok: false,
        error: {
          code: "skill.error.approval_required",
          message: `The skill "${skill.slug}" needs the person's confirmation before it runs`,
        },
      };
    }

    if (skill.kind === "mcp") return this.executeMcp(call, run, skill);

    let bearerToken: string | undefined;
    if (skill.auth === "user_token") {
      bearerToken = await this.openCredential(call, run);
      if (bearerToken === undefined) {
        return {
          ok: false,
          error: {
            code: "skill.error.auth_required",
            message: "The person's session is missing or has expired. Ask them to sign in again.",
          },
        };
      }
    }

    const secret = this.deps.secrets.open(skill.sealedSecret, skill.id);
    const result = await this.deps.invoker.invoke({
      url: skill.url,
      kind: skill.kind,
      method: skill.method,
      ...(bearerToken === undefined ? {} : { bearerToken }),
      timeoutMs: skill.timeoutMs,
      idempotent: skill.idempotent,
      secret,
      slug: skill.slug,
      version: skill.version,
      arguments: call.arguments,
      mode: "live",
      callId: call.callId,
      messageId: call.idempotencyKey,
      runId: run.id,
      conversationId: run.conversationId,
    });
    return result.outcome;
  }

  /**
   * An `mcp` skill: the tool on its server's current URL, with the server's token. The token is
   * the company's, sealed per server; the person's credential is never forwarded to an MCP server.
   */
  private async executeMcp(call: SkillCall, run: Run, skill: SkillRecord): Promise<SkillOutcome> {
    const server =
      skill.mcp === undefined || this.deps.mcpServers === undefined
        ? undefined
        : await this.deps.mcpServers.get(skill.companyId, skill.mcp.serverId);
    if (server === undefined || skill.mcp === undefined) return unknownSkill(call.skill);
    if (server.apiKeyId !== null && server.sealedToken === null) {
      // Its API key is revoked or switched off for MCP: the company paused it on purpose.
      return {
        ok: false,
        error: {
          code: "skill.error.paused",
          message: `The tool "${call.skill}" is paused by the company right now. Tell the person it is not available and do not retry it.`,
        },
      };
    }
    const bearerToken =
      server.sealedToken === null
        ? undefined
        : this.deps.secrets.open(server.sealedToken, server.id);
    // Who is talking, as the company itself named them when it opened the conversation.
    const endUserId = (
      await this.deps.persistence.withTenant(call.tenantId, (r) =>
        r.conversations.get(run.conversationId),
      )
    )?.endUserId;
    const invocation: SkillInvocation = {
      url: server.url,
      kind: "mcp",
      ...(bearerToken === undefined ? {} : { bearerToken }),
      timeoutMs: skill.timeoutMs,
      idempotent: skill.idempotent,
      secret: "",
      slug: skill.slug,
      version: skill.version,
      arguments: call.arguments,
      mode: "live",
      callId: call.callId,
      messageId: call.idempotencyKey,
      runId: run.id,
      conversationId: run.conversationId,
      ...(endUserId === undefined ? {} : { endUserId }),
      mcp: {
        tool: skill.mcp.tool,
        ...(server.protocolVersion === null ? {} : { protocolVersion: server.protocolVersion }),
      },
    };
    return (await this.deps.invoker.invoke(invocation)).outcome;
  }

  /** The person's credential for the run's conversation, in the clear, or `undefined` if unusable. */
  private async openCredential(call: SkillCall, run: Run): Promise<string | undefined> {
    const { clock } = this.deps;
    if (clock === undefined) return undefined;
    const stored = await this.deps.persistence.withTenant(call.tenantId, (r) =>
      r.endUserCredentials.get(run.conversationId),
    );
    if (stored === undefined || stored.expiresAt <= clock.now()) return undefined;
    try {
      // Sealed for this conversation only: a credential copied from another one does not open.
      return this.deps.secrets.open(stored.sealed, run.conversationId);
    } catch {
      return undefined;
    }
  }
}
