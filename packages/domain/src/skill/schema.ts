import { isJsonObject, type JsonObject, type JsonValue } from "../shared/json";

/**
 * The strict subset of JSON Schema a skill may declare for its arguments. It is the subset every
 * model provider accepts for tool calls: objects that forbid extra properties and list every
 * property as required, with an optional one written as a union with `null`.
 *
 *   { "type": "object", "additionalProperties": false,
 *     "properties": { "city": { "type": "string", "description": "..." },
 *                     "notes": { "type": ["string", "null"] } },
 *     "required": ["city", "notes"] }
 *
 * Anything outside the subset (`$ref`, `oneOf`, `pattern`...) is refused when the skill is
 * registered, not when the assistant calls it.
 */

const SCALARS = ["string", "number", "integer", "boolean"] as const;
type Scalar = (typeof SCALARS)[number];

const MAX_DEPTH = 4;
const MAX_PROPERTIES = 30;
const MAX_ENUM = 50;
const NODE_KEYS = new Set([
  "type",
  "description",
  "enum",
  "items",
  "properties",
  "required",
  "additionalProperties",
]);

const isScalar = (v: unknown): v is Scalar => SCALARS.some((s) => s === v);

interface TypeInfo {
  readonly base: string;
  readonly nullable: boolean;
}

function typeOf(node: JsonObject, path: string, problems: string[]): TypeInfo | undefined {
  const t = node["type"];
  if (typeof t === "string") return { base: t, nullable: false };
  if (Array.isArray(t) && t.length === 2 && t.includes("null")) {
    const options: readonly JsonValue[] = t;
    const base = options.find((x) => x !== "null");
    if (typeof base === "string") return { base, nullable: true };
  }
  problems.push(`${path}: "type" must be one type, or a type and "null" for an optional field`);
  return undefined;
}

function checkNode(node: unknown, path: string, depth: number, problems: string[]): void {
  if (!isJsonObject(node)) {
    problems.push(`${path}: must be an object`);
    return;
  }
  for (const key of Object.keys(node)) {
    if (!NODE_KEYS.has(key)) problems.push(`${path}: "${key}" is not supported`);
  }
  if (node["description"] !== undefined && typeof node["description"] !== "string") {
    problems.push(`${path}: "description" must be text`);
  }
  const info = typeOf(node, path, problems);
  if (info === undefined) return;

  if (info.base === "object") {
    if (depth >= MAX_DEPTH) {
      problems.push(`${path}: too deeply nested (at most ${String(MAX_DEPTH)} levels)`);
      return;
    }
    checkObject(node, path, depth, problems);
  } else if (info.base === "array") {
    if (node["items"] === undefined) problems.push(`${path}: an array needs "items"`);
    else checkNode(node["items"], `${path}[]`, depth + 1, problems);
  } else if (isScalar(info.base)) {
    const values = node["enum"];
    if (values !== undefined) {
      if (!Array.isArray(values) || values.length === 0 || values.length > MAX_ENUM) {
        problems.push(`${path}: "enum" must list 1 to ${String(MAX_ENUM)} values`);
      } else if (!values.every((v) => matchesScalar(info.base, v))) {
        problems.push(`${path}: every "enum" value must be a ${info.base}`);
      }
    }
  } else {
    problems.push(`${path}: type "${info.base}" is not supported`);
  }
}

function checkObject(node: JsonObject, path: string, depth: number, problems: string[]): void {
  if (node["additionalProperties"] !== false) {
    problems.push(`${path}: "additionalProperties" must be false`);
  }
  const properties = node["properties"];
  if (!isJsonObject(properties)) {
    problems.push(`${path}: "properties" must be an object`);
    return;
  }
  const names = Object.keys(properties);
  if (names.length > MAX_PROPERTIES) {
    problems.push(`${path}: at most ${String(MAX_PROPERTIES)} properties`);
  }
  const required = node["required"];
  if (!Array.isArray(required) || !required.every((r) => typeof r === "string")) {
    problems.push(`${path}: "required" must list every property`);
  } else {
    const missing = names.filter((n) => !required.includes(n));
    const unknown = required.filter((r) => typeof r === "string" && !names.includes(r));
    if (missing.length > 0) {
      problems.push(
        `${path}: every property must be in "required" (missing: ${missing.join(", ")})`,
      );
    }
    if (unknown.length > 0) problems.push(`${path}: "required" names unknown properties`);
  }
  for (const name of names) {
    checkNode(properties[name], `${path}.${name}`, depth + 1, problems);
  }
}

/** Problems that keep a schema out of the subset. Empty means it is valid. */
export function strictSchemaProblems(schema: unknown): string[] {
  const problems: string[] = [];
  if (!isJsonObject(schema)) return ["The schema must be an object"];
  if (schema["type"] !== "object")
    problems.push('The schema must have "type": "object" at the top');
  checkNode(schema, "$", 0, problems);
  return problems;
}

function matchesScalar(base: string, value: unknown): boolean {
  switch (base) {
    case "string":
      return typeof value === "string";
    case "boolean":
      return typeof value === "boolean";
    case "number":
      return typeof value === "number" && Number.isFinite(value);
    case "integer":
      return typeof value === "number" && Number.isInteger(value);
    default:
      return false;
  }
}

function checkValue(
  node: JsonObject,
  value: JsonValue | undefined,
  path: string,
  out: string[],
): void {
  const problems: string[] = [];
  const info = typeOf(node, path, problems);
  if (info === undefined) return;
  if (value === undefined) {
    out.push(`${path}: is required`);
    return;
  }
  if (value === null) {
    if (!info.nullable) out.push(`${path}: cannot be null`);
    return;
  }
  if (info.base === "object") {
    if (!isJsonObject(value)) return void out.push(`${path}: must be an object`);
    const properties = isJsonObject(node["properties"]) ? node["properties"] : {};
    for (const key of Object.keys(value)) {
      if (!(key in properties)) out.push(`${path}.${key}: is not an allowed field`);
    }
    for (const [name, child] of Object.entries(properties)) {
      if (isJsonObject(child)) checkValue(child, value[name], `${path}.${name}`, out);
    }
  } else if (info.base === "array") {
    if (!Array.isArray(value)) {
      out.push(`${path}: must be a list`);
      return;
    }
    const list: readonly JsonValue[] = value;
    const items = node["items"];
    if (isJsonObject(items)) {
      list.forEach((item, i) => {
        checkValue(items, item, `${path}[${String(i)}]`, out);
      });
    }
  } else if (!matchesScalar(info.base, value)) {
    out.push(`${path}: must be a ${info.base}`);
  } else if (Array.isArray(node["enum"]) && !node["enum"].includes(value)) {
    out.push(`${path}: must be one of ${node["enum"].map((v) => JSON.stringify(v)).join(", ")}`);
  }
}

/** Why the arguments do not fit the schema. Empty means they do. The schema must be valid. */
export function argumentProblems(schema: JsonObject, args: JsonObject): string[] {
  const out: string[] = [];
  checkValue(schema, args, "$", out);
  return out;
}
