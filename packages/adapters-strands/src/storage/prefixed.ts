import type { Storage } from "@strands-agents/sdk/storage";

/** A view of `storage` where every key lives under `prefix`. `list` gives keys back without it. */
export function prefixed(storage: Storage, prefix: string): Storage {
  const p = prefix.endsWith("/") ? prefix : `${prefix}/`;
  return {
    write: (key, data) => storage.write(`${p}${key}`, data),
    read: (key) => storage.read(`${p}${key}`),
    delete: (key) => storage.delete(`${p}${key}`),
    list: async (query) => (await storage.list(`${p}${query}`)).map((key) => key.slice(p.length)),
  };
}
