import {
  asCallId,
  asConversationId,
  asItemId,
  asRunId,
  asTenantId,
  type CallId,
  type ConversationId,
  type ItemId,
  type RunId,
  type TenantId,
} from "../shared/ids";
import { domainError, type DomainError, type ToolError } from "../shared/errors";
import { isJsonObject, type JsonObject, type JsonValue } from "../shared/json";
import { err, ok, type Result } from "../shared/result";
import { asInstant, type Instant } from "../shared/time";

export const ITEM_TYPES = [
  "user_message",
  "assistant_message",
  "tool_call",
  "tool_result",
  "reasoning",
  "system_event",
] as const;
export type ItemType = (typeof ITEM_TYPES)[number];

/** Typed parts so a channel can degrade them later (F10). Never a bare string. */
export type ResponsePart =
  | { readonly type: "text"; readonly text: string }
  | {
      readonly type: "card";
      readonly title: string;
      readonly body?: string;
      readonly actions?: readonly { readonly id: string; readonly label: string }[];
    }
  | {
      readonly type: "options";
      readonly prompt: string;
      readonly options: readonly { readonly id: string; readonly label: string }[];
    };

export type ToolOutcome =
  | { readonly kind: "data"; readonly data: JsonValue }
  | { readonly kind: "error"; readonly error: ToolError };

interface ItemBase {
  readonly id: ItemId;
  readonly tenantId: TenantId;
  readonly conversationId: ConversationId;
  /** The run that produced the item. Absent only for items written outside a run. */
  readonly runId?: RunId;
  /** Position in the conversation log, assigned when appended. Starts at 1. */
  readonly sequence: number;
  /** Idempotency key, unique per conversation. Appending an existing key is a no-op. */
  readonly key: string;
  readonly createdAt: Instant;
}

export type Item = ItemBase &
  (
    | { readonly type: "user_message"; readonly text: string }
    | { readonly type: "assistant_message"; readonly parts: readonly ResponsePart[] }
    | {
        readonly type: "tool_call";
        readonly callId: CallId;
        readonly skill: string;
        readonly arguments: JsonObject;
      }
    | { readonly type: "tool_result"; readonly callId: CallId; readonly outcome: ToolOutcome }
    | {
        readonly type: "reasoning";
        /** Opaque. Stored as is and replayed only to the provider that produced it. */
        readonly provider: string;
        readonly payload: JsonValue;
      }
    | { readonly type: "system_event"; readonly event: string; readonly details: JsonObject }
  );

/** Distributive Omit so each variant keeps its own fields. */
type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;

/** What a caller supplies. The repository assigns `sequence`. */
export type NewItem = DistributiveOmit<Item, "sequence">;

export function itemToJson(item: Item): JsonObject {
  return item as unknown as JsonObject;
}

const bad = (message: string): DomainError => domainError("VALIDATION_FAILED", message, "platform");

function str(source: JsonObject, field: string): string | undefined {
  const value = source[field];
  return typeof value === "string" ? value : undefined;
}

/** Parse at the edge (database, replay) so the inside can trust the shape. */
export function parseItemJson(input: unknown): Result<Item, DomainError> {
  if (!isJsonObject(input)) return err(bad("item must be an object"));
  const type = str(input, "type");
  const id = str(input, "id");
  const tenant = str(input, "tenantId");
  const conversation = str(input, "conversationId");
  const key = str(input, "key");
  const sequence = input["sequence"];
  const createdAt = input["createdAt"];
  if (
    id === undefined ||
    tenant === undefined ||
    conversation === undefined ||
    key === undefined ||
    typeof sequence !== "number" ||
    typeof createdAt !== "number"
  ) {
    return err(bad("item is missing a base field"));
  }
  const run = str(input, "runId");
  const base = {
    id: asItemId(id),
    tenantId: asTenantId(tenant),
    conversationId: asConversationId(conversation),
    ...(run === undefined ? {} : { runId: asRunId(run) }),
    sequence,
    key,
    createdAt: asInstant(createdAt),
  };
  switch (type) {
    case "user_message": {
      const text = str(input, "text");
      return text === undefined ? err(bad("user_message needs text")) : ok({ ...base, type, text });
    }
    case "assistant_message": {
      const parts = input["parts"];
      if (!Array.isArray(parts)) return err(bad("assistant_message needs parts"));
      return ok({ ...base, type, parts: parts as readonly ResponsePart[] });
    }
    case "tool_call": {
      const callId = str(input, "callId");
      const skill = str(input, "skill");
      const args = input["arguments"];
      if (callId === undefined || skill === undefined || !isJsonObject(args)) {
        return err(bad("tool_call needs callId, skill and arguments"));
      }
      return ok({ ...base, type, callId: asCallId(callId), skill, arguments: args });
    }
    case "tool_result": {
      const callId = str(input, "callId");
      const outcome = input["outcome"];
      if (callId === undefined || !isJsonObject(outcome)) {
        return err(bad("tool_result needs callId and outcome"));
      }
      if (outcome["kind"] !== "data" && outcome["kind"] !== "error") {
        return err(bad("tool_result outcome kind is unknown"));
      }
      return ok({
        ...base,
        type,
        callId: asCallId(callId),
        outcome: outcome as unknown as ToolOutcome,
      });
    }
    case "reasoning": {
      const provider = str(input, "provider");
      const payload = input["payload"];
      if (provider === undefined || payload === undefined) {
        return err(bad("reasoning needs provider and payload"));
      }
      return ok({ ...base, type, provider, payload });
    }
    case "system_event": {
      const event = str(input, "event");
      const details = input["details"];
      if (event === undefined || !isJsonObject(details)) {
        return err(bad("system_event needs event and details"));
      }
      return ok({ ...base, type, event, details });
    }
    default:
      return err(bad(`unknown item type: ${String(type)}`));
  }
}
