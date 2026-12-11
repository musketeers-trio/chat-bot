import {
  asBotVersionId,
  asCallId,
  asConversationId,
  asInstant,
  asItemId,
  asRunId,
  asTenantId,
  ZERO_USAGE,
  type Approval,
  type Conversation,
  type NewItem,
  type Run,
  type Step,
} from "@chatbot/domain";

/**
 * Deterministic UUID-shaped id from a label, so fixtures read well and still fit uuid columns.
 * (FNV-1a, four rounds with different seeds. Not for production ids.)
 */
export function uuidFor(label: string): string {
  let hex = "";
  for (let round = 0; round < 4; round += 1) {
    let hash = (0x811c9dc5 + round * 0x9e3779b1) >>> 0;
    for (const char of `${String(round)}:${label}`) {
      hash ^= char.charCodeAt(0);
      hash = Math.imul(hash, 0x01000193) >>> 0;
    }
    hex += hash.toString(16).padStart(8, "0");
  }
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

export const TENANT_A = asTenantId(uuidFor("tenant-a"));
export const TENANT_B = asTenantId(uuidFor("tenant-b"));
export const BOT_VERSION = asBotVersionId(uuidFor("bot-v1"));
export const CONV_1 = asConversationId(uuidFor("conv-1"));
export const RUN_1 = asRunId(uuidFor("run-1"));
export const RUN_2 = asRunId(uuidFor("run-2"));

export function sampleConversation(overrides: Partial<Conversation> = {}): Conversation {
  return {
    id: CONV_1,
    tenantId: TENANT_A,
    botVersionId: BOT_VERSION,
    status: "bot",
    createdAt: asInstant(1),
    ...overrides,
  };
}

export function sampleRun(overrides: Partial<Run> = {}): Run {
  return {
    id: RUN_1,
    tenantId: TENANT_A,
    conversationId: CONV_1,
    botVersionId: BOT_VERSION,
    status: "queued",
    triggerItemId: asItemId(uuidFor("item-1")),
    cancelRequested: false,
    createdAt: asInstant(1),
    ...overrides,
  };
}

export function sampleUserItem(
  key: string,
  text = "hello",
  overrides: Partial<NewItem> = {},
): NewItem {
  return {
    id: asItemId(uuidFor(`item-${key}`)),
    tenantId: TENANT_A,
    conversationId: CONV_1,
    key,
    createdAt: asInstant(1),
    type: "user_message",
    text,
    ...overrides,
  } as NewItem;
}

export function sampleStep(overrides: Partial<Step> = {}): Step {
  return {
    runId: RUN_1,
    tenantId: TENANT_A,
    index: 0,
    status: "acting",
    text: "",
    toolCalls: [],
    finishReason: "stop",
    usage: ZERO_USAGE,
    createdAt: asInstant(1),
    ...overrides,
  };
}

declare function setTimeout(callback: () => void, ms: number): unknown;

export const sleep = (ms: number): Promise<void> =>
  new Promise((resolve) => {
    setTimeout(resolve, ms);
  });

/** Polls until `predicate` holds. Real timers, so it also works against Redis. */
export async function waitFor(
  predicate: () => boolean | Promise<boolean>,
  timeoutMs = 5_000,
  intervalMs = 10,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!(await predicate())) {
    if (Date.now() > deadline) throw new Error(`waitFor timed out after ${String(timeoutMs)} ms`);
    await sleep(intervalMs);
  }
}

export function sampleApproval(overrides: Partial<Approval> = {}): Approval {
  return {
    tenantId: TENANT_A,
    runId: RUN_1,
    callId: asCallId("call-1"),
    skill: "create_service",
    inputHash: "hash-1",
    status: "pending",
    createdAt: asInstant(10),
    ...overrides,
  };
}
