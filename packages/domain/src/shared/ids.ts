declare const brand: unique symbol;

/** A string or number that the type system treats as a distinct kind of value. */
export type Brand<T, B extends string> = T & { readonly [brand]: B };

export type TenantId = Brand<string, "TenantId">;
export type ConversationId = Brand<string, "ConversationId">;
export type ItemId = Brand<string, "ItemId">;
export type RunId = Brand<string, "RunId">;
export type BotVersionId = Brand<string, "BotVersionId">;
/** Provider-assigned id that joins a tool call to its result. Unique within a run. */
export type CallId = Brand<string, "CallId">;
export type ClientEventId = Brand<string, "ClientEventId">;
/** The company's own id for the person who is talking (`end_user.id`). Opaque to the platform. */
export type EndUserId = Brand<string, "EndUserId">;

function nonEmpty(kind: string, value: string): string {
  // An empty id is a programmer error (parse at the edge), so this one throws.
  if (value.length === 0) throw new TypeError(`${kind} must not be empty`);
  return value;
}

export const asTenantId = (value: string): TenantId => nonEmpty("TenantId", value) as TenantId;
export const asConversationId = (value: string): ConversationId =>
  nonEmpty("ConversationId", value) as ConversationId;
export const asItemId = (value: string): ItemId => nonEmpty("ItemId", value) as ItemId;
export const asRunId = (value: string): RunId => nonEmpty("RunId", value) as RunId;
export const asBotVersionId = (value: string): BotVersionId =>
  nonEmpty("BotVersionId", value) as BotVersionId;
export const asCallId = (value: string): CallId => nonEmpty("CallId", value) as CallId;
export const asClientEventId = (value: string): ClientEventId =>
  nonEmpty("ClientEventId", value) as ClientEventId;
export const asEndUserId = (value: string): EndUserId => nonEmpty("EndUserId", value) as EndUserId;
