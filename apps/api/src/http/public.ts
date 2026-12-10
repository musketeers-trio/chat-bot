import type { Item, Run, RunEvent } from "@chatbot/domain";

const iso = (ms: number): string => new Date(ms).toISOString();

export interface PublicRun {
  readonly id: string;
  readonly status: Run["status"];
  readonly conversation_id: string;
  readonly cancel_requested: boolean;
  readonly error: { code: string; message: string; details?: unknown } | null;
  readonly created_at: string;
  readonly started_at: string | null;
  readonly finished_at: string | null;
}

/** Domain objects are never serialized directly: they are mapped to the public contract. */
export function toPublicRun(run: Run): PublicRun {
  return {
    id: run.id,
    status: run.status,
    conversation_id: run.conversationId,
    cancel_requested: run.cancelRequested,
    error:
      run.error === undefined
        ? null
        : {
            code: run.error.code,
            message: run.error.message,
            ...(run.error.details === undefined ? {} : { details: run.error.details }),
          },
    created_at: iso(run.createdAt),
    started_at: run.startedAt === undefined ? null : iso(run.startedAt),
    finished_at: run.finishedAt === undefined ? null : iso(run.finishedAt),
  };
}

export interface PublicMessage {
  readonly id: string;
  readonly role: "user" | "assistant";
  readonly parts: readonly unknown[];
  readonly run_id: string | null;
  readonly created_at: string;
}

/** Only what a chat UI shows. Tool calls, reasoning and system events stay internal. */
export function toPublicMessage(item: Item): PublicMessage | undefined {
  if (item.type === "user_message") {
    return {
      id: item.id,
      role: "user",
      parts: [{ type: "text", text: item.text }],
      run_id: item.runId ?? null,
      created_at: iso(item.createdAt),
    };
  }
  if (item.type === "assistant_message") {
    return {
      id: item.id,
      role: "assistant",
      parts: item.parts,
      run_id: item.runId ?? null,
      created_at: iso(item.createdAt),
    };
  }
  return undefined;
}

/** Keys under these names hold tenant-defined data and keep their own casing. */
const OPAQUE_KEYS = new Set(["arguments", "summary", "details"]);

const snake = (key: string): string => key.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`);

function snakeKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(snakeKeys);
  if (typeof value !== "object" || value === null) return value;
  return Object.fromEntries(
    Object.entries(value).map(([key, entry]) => [
      snake(key),
      OPAQUE_KEYS.has(key) ? entry : snakeKeys(entry),
    ]),
  );
}

/** The SSE `data` of an event: its payload in snake_case, without the transport id and run id. */
export function toPublicEventData(event: RunEvent): unknown {
  const payload = Object.fromEntries(
    Object.entries(event).filter(([key]) => key !== "id" && key !== "runId"),
  );
  return snakeKeys(payload);
}
