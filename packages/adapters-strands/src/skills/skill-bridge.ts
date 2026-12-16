import {
  asCallId,
  type JsonObject,
  type JsonValue,
  type RunId,
  type TenantId,
  type ToolDefinition,
} from "@chatbot/domain";
import type { SkillExecutor, SkillOutcome } from "@chatbot/ports";
import {
  JsonBlock,
  TextBlock,
  tool,
  ToolResultBlock,
  type InvokableTool,
  type JSONValue,
} from "@strands-agents/sdk";
import type { Storage } from "@strands-agents/sdk/storage";

export interface SkillBridgeDeps {
  readonly tenantId: TenantId;
  readonly runId: RunId;
  readonly executor: SkillExecutor;
  readonly definitions: readonly ToolDefinition[];
  /**
   * Where a tool call is written down BEFORE it runs. Strands only adds the assistant's tool call
   * to the history once the tools finish, so without this a crash loses the model's decision.
   */
  readonly intents: Storage;
}

/** What the model asked for, in the shape both the live loop and the recovery path have. */
export interface ToolUse {
  readonly toolUseId: string;
  readonly name: string;
  readonly input: unknown;
}

export interface ToolIntent {
  readonly toolUseId: string;
  readonly name: string;
  readonly input: JsonObject;
}

const asObject = (value: unknown): JsonObject =>
  typeof value === "object" && value !== null && !Array.isArray(value) ? (value as JsonObject) : {};

/** Our JSON type is deeply `readonly`; the SDK's is mutable. A copy at the border satisfies both. */
const forSdk = (value: JsonValue): JSONValue => JSON.parse(JSON.stringify(value)) as JSONValue;

/**
 * Exposes a company's skills to a Strands agent as tools, and runs every call through our
 * `SkillExecutor`, so signing, egress and the idempotency key stay where they are today.
 *
 * The idempotency key is `runId:stepIndex:callId` as the port documents. Strands does not tell a
 * tool which step it is in, so `stepIndex` is a constant 0: the id Strands gives every tool use
 * (`callId`) is already unique within the run.
 */
export class SkillBridge {
  readonly tools: InvokableTool<unknown, JSONValue>[];
  private readonly encoder = new TextEncoder();
  private readonly decoder = new TextDecoder();

  constructor(private readonly deps: SkillBridgeDeps) {
    this.tools = deps.definitions.map((definition) =>
      tool({
        name: definition.name,
        description: definition.description,
        inputSchema: definition.inputSchema,
        callback: async (input, context) => {
          const toolUseId = context.toolUse.toolUseId;
          // Persist, then act: from here on a replacement worker knows this call exists.
          await this.record({ toolUseId, name: definition.name, input: asObject(input) });
          const outcome = await this.execute(definition.name, toolUseId, input);
          // A tenant-side failure is data for the model: Strands turns a throw into an error result.
          if (!outcome.ok) throw new Error(`${outcome.error.code}: ${outcome.error.message}`);
          return forSdk(outcome.data);
        },
      }),
    );
  }

  private key(toolUseId: string): string {
    return `${this.deps.runId}/${toolUseId}`;
  }

  private async record(intent: ToolIntent): Promise<void> {
    const body = JSON.stringify({ name: intent.name, input: intent.input });
    await this.deps.intents.write(this.key(intent.toolUseId), this.encoder.encode(body));
  }

  /** Every tool call this run wrote down, whether or not it finished. */
  async intentsOfRun(): Promise<ToolIntent[]> {
    const prefix = `${this.deps.runId}/`;
    const found: ToolIntent[] = [];
    for (const key of await this.deps.intents.list(prefix)) {
      const bytes = await this.deps.intents.read(key);
      if (bytes === null) continue;
      const parsed = JSON.parse(this.decoder.decode(bytes)) as { name: string; input: JsonObject };
      found.push({ toolUseId: key.slice(prefix.length), name: parsed.name, input: parsed.input });
    }
    return found;
  }

  /** Runs one call through the port. Throws only on a platform failure. */
  execute(skill: string, toolUseId: string, input: unknown): Promise<SkillOutcome> {
    return this.deps.executor.execute({
      tenantId: this.deps.tenantId,
      runId: this.deps.runId,
      stepIndex: 0,
      callId: asCallId(toolUseId),
      skill,
      arguments: asObject(input),
      idempotencyKey: `${this.deps.runId}:0:${toolUseId}`,
    });
  }

  /** Settles a tool use the loop never finished, as a tool result the history can carry. */
  async settle(use: ToolUse): Promise<ToolResultBlock> {
    if (!this.deps.definitions.some((definition) => definition.name === use.name)) {
      return new ToolResultBlock({
        toolUseId: use.toolUseId,
        status: "error",
        content: [new TextBlock(`Unknown tool ${use.name}`)],
      });
    }
    const outcome = await this.execute(use.name, use.toolUseId, use.input);
    return outcome.ok
      ? new ToolResultBlock({
          toolUseId: use.toolUseId,
          status: "success",
          content: [new JsonBlock({ json: forSdk(outcome.data) })],
        })
      : new ToolResultBlock({
          toolUseId: use.toolUseId,
          status: "error",
          content: [new TextBlock(`${outcome.error.code}: ${outcome.error.message}`)],
        });
  }
}
