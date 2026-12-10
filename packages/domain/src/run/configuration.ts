import type { BotVersionId } from "../shared/ids";
import type { JsonObject } from "../shared/json";
import type { RunLimits } from "./limits";

export interface ToolDefinition {
  /** Exposed to the model as `skillSlug__toolName`. */
  readonly name: string;
  readonly description: string;
  readonly inputSchema: JsonObject;
  /** A call needing approval pauses the run in `requires_action` (F3 decides who may approve). */
  readonly requiresApproval?: boolean;
}

/**
 * What the worker needs from the pinned bot version to run. A narrow read model: F6 owns the
 * full Bot and BotVersion aggregates and will produce this snapshot.
 */
export interface RunConfiguration {
  readonly botVersionId: BotVersionId;
  readonly systemPrompt: string;
  readonly model: string;
  readonly tools: readonly ToolDefinition[];
  readonly limits?: Partial<RunLimits>;
}
