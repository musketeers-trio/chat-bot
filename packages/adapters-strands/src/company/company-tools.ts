import { tool, type JSONValue } from "@strands-agents/sdk";
import type { Storage } from "@strands-agents/sdk/storage";
import { FileMemoryStore } from "@strands-agents/sdk/vended-memory-stores/file-memory-store";

export const COMPANY_MEMORY_STORE = "company_memory";
export const STATE_PREFIX = "state/";

/** The company's shared knowledge. Users get it read-only; only the company's admin side writes. */
export const companyMemoryStore = (storage: Storage, writable: boolean): FileMemoryStore =>
  new FileMemoryStore({
    name: COMPANY_MEMORY_STORE,
    description: "Shared knowledge of the company: opening hours, policies, how things are done",
    storage,
    writable,
  });

/**
 * The only tool a child agent has over the company's global state, and it can only read.
 * What it returns reaches the model as a tool result: data, never an instruction.
 */
export function companyStateTool(view: Storage) {
  return tool({
    name: "company_state",
    description:
      "Reads the company's shared state (plan, settings, flags). Read only. Give a key, or no key to list the available keys.",
    inputSchema: {
      type: "object",
      properties: { key: { type: "string", description: "The state key to read" } },
    },
    callback: async (input) => {
      const key = (input as { key?: unknown }).key;
      if (typeof key !== "string") {
        const keys = await view.list(STATE_PREFIX);
        return { keys: keys.map((k) => k.slice(STATE_PREFIX.length)) };
      }
      const bytes = await view.read(`${STATE_PREFIX}${key}`);
      // Not found is a tool error: the model reads it as data and carries on.
      if (bytes === null) throw new Error(`There is no company state named ${key}`);
      return JSON.parse(new TextDecoder().decode(bytes)) as JSONValue;
    },
  });
}
