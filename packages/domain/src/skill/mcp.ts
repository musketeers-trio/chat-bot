import { isJsonObject, type JsonObject, type JsonValue } from "../shared/json";
import { isValidSkillSlug } from "./name";
import { strictSchemaProblems } from "./schema";

/**
 * Tools discovered on a company's MCP server become skills. Their schemas are written by the
 * server's author in any JSON Schema style, so they are rewritten into the strict subset the
 * providers accept (see `schema.ts`). The server still validates what it receives: the rewrite only
 * drops hints (`default`, `minimum`, `pattern`...) and never widens what the model may send.
 */

/** Hints that do not change the shape of the data. Dropped, never refused. */
const DROPPED = new Set([
  "$schema",
  "$id",
  "$comment",
  "title",
  "default",
  "examples",
  "format",
  "minimum",
  "maximum",
  "exclusiveMinimum",
  "exclusiveMaximum",
  "multipleOf",
  "minLength",
  "maxLength",
  "pattern",
  "minItems",
  "maxItems",
  "uniqueItems",
  "minProperties",
  "maxProperties",
  "readOnly",
  "writeOnly",
  "deprecated",
  "const",
  "contentMediaType",
  "contentEncoding",
]);
const KEPT = new Set([
  "type",
  "description",
  "enum",
  "items",
  "properties",
  "required",
  "additionalProperties",
  "anyOf",
]);

export type StrictSchemaResult =
  | { readonly ok: true; readonly schema: JsonObject }
  | { readonly ok: false; readonly problems: readonly string[] };

/** `anyOf: [X, {type: "null"}]` (Python's `Optional[X]`) as `X` with a nullable type. */
function unwrapNullableAnyOf(node: JsonObject, path: string, problems: string[]): JsonObject {
  const options = node["anyOf"];
  if (options === undefined) return node;
  const rest: Record<string, JsonValue> = { ...node };
  delete rest["anyOf"];
  if (!Array.isArray(options) || options.length !== 2) {
    problems.push(`${path}: "anyOf" is only supported as one type or null`);
    return rest;
  }
  const list: readonly JsonValue[] = options;
  const isNull = (o: JsonValue): boolean => isJsonObject(o) && o["type"] === "null";
  const inner = list.find((o) => !isNull(o));
  if (!list.some(isNull) || !isJsonObject(inner) || typeof inner["type"] !== "string") {
    problems.push(`${path}: "anyOf" is only supported as one type or null`);
    return rest;
  }
  return { ...inner, ...rest, type: [inner["type"], "null"] };
}

const withNull = (type: JsonValue | undefined): JsonValue | undefined => {
  if (typeof type === "string") return type === "null" ? type : [type, "null"];
  return type; // already a [type, "null"] union, or invalid (reported by the strict check)
};

function convert(raw: unknown, path: string, problems: string[]): JsonValue {
  if (!isJsonObject(raw)) {
    problems.push(`${path}: must be an object`);
    return {};
  }
  const node = unwrapNullableAnyOf(raw, path, problems);
  const out: Record<string, JsonValue> = {};
  for (const [key, value] of Object.entries(node)) {
    if (DROPPED.has(key) || key === "$defs" || key === "definitions") continue;
    if (!KEPT.has(key)) {
      problems.push(`${path}: "${key}" is not supported`);
      continue;
    }
    out[key] = value;
  }
  if (out["type"] === undefined) problems.push(`${path}: needs a "type"`);
  const type = out["type"];
  const types: readonly JsonValue[] = Array.isArray(type) ? type : [type ?? null];
  const base = types.find((t) => t !== "null");

  if (base === "object") {
    if (isJsonObject(out["additionalProperties"])) {
      problems.push(
        `${path}: free-form maps ("additionalProperties" with a schema) are not supported`,
      );
    }
    const properties = isJsonObject(out["properties"]) ? out["properties"] : {};
    const required = Array.isArray(out["required"])
      ? out["required"].filter((r): r is string => typeof r === "string")
      : [];
    const converted: Record<string, JsonValue> = {};
    for (const [name, child] of Object.entries(properties)) {
      const value = convert(child, `${path}.${name}`, problems);
      converted[name] =
        required.includes(name) || !isJsonObject(value)
          ? value
          : { ...value, type: withNull(value["type"]) ?? null };
    }
    out["properties"] = converted;
    out["required"] = Object.keys(converted);
    out["additionalProperties"] = false;
  } else if (base === "array" && out["items"] !== undefined) {
    out["items"] = convert(out["items"], `${path}[]`, problems);
  }
  return out;
}

/** The strict-subset version of a tool's input schema, or why there is none. */
export function toStrictSchema(schema: unknown): StrictSchemaResult {
  if (!isJsonObject(schema)) return { ok: false, problems: ["The schema must be an object"] };
  if (schema["type"] !== "object") {
    return { ok: false, problems: ['The schema must have "type": "object" at the top'] };
  }
  const problems: string[] = [];
  const converted = convert(schema, "$", problems) as JsonObject;
  if (problems.length > 0) return { ok: false, problems };
  const strict = strictSchemaProblems(converted);
  return strict.length > 0 ? { ok: false, problems: strict } : { ok: true, schema: converted };
}

/** Leaves room for `__` and a useful tool part within the 64-character skill name. */
const MAX_SERVER_SLUG = 30;
const MAX_SLUG = 64;

/** An MCP server's slug: a skill slug short enough to prefix its tools' names. */
export const isValidMcpServerSlug = (value: string): boolean =>
  isValidSkillSlug(value) && value.length <= MAX_SERVER_SLUG;

/**
 * The name the model sees for one tool of a server: `serverSlug__tool`, in the skill alphabet and
 * at most 64 characters. `undefined` when nothing of the tool's name is usable.
 */
export function mcpToolSlug(serverSlug: string, toolName: string): string | undefined {
  const tool = toolName
    .toLowerCase()
    .replace(/[^a-z0-9_]+/g, "_")
    .replace(/^_+|_+$/g, "");
  if (tool === "") return undefined;
  return `${serverSlug}__${tool}`.slice(0, MAX_SLUG);
}
