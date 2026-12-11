import type { JsonValue } from "../shared/json";

/**
 * JSON text with object keys in sorted order, so the same value always gives the same text. It is
 * what gets hashed to bind an approval to the exact arguments the person was shown.
 */
export function canonicalJson(value: JsonValue): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value))
    return `[${(value as readonly JsonValue[]).map(canonicalJson).join(",")}]`;
  const object = value as Readonly<Record<string, JsonValue>>;
  const keys = Object.keys(object).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson(object[k] as JsonValue)}`).join(",")}}`;
}
