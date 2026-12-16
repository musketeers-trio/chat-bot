import { describe, expect, it } from "vitest";

import { isValidMcpServerSlug, mcpToolSlug, toStrictSchema } from "./mcp";
import { strictSchemaProblems } from "./schema";

describe("toStrictSchema", () => {
  it("turns optional properties into required nullable ones and forbids extra properties", () => {
    const result = toStrictSchema({
      type: "object",
      properties: {
        city: { type: "string", description: "City name" },
        days: { type: "integer", minimum: 1, default: 3 },
      },
      required: ["city"],
    });
    expect(result).toEqual({
      ok: true,
      schema: {
        type: "object",
        additionalProperties: false,
        properties: {
          city: { type: "string", description: "City name" },
          days: { type: ["integer", "null"] },
        },
        required: ["city", "days"],
      },
    });
    expect(result.ok && strictSchemaProblems(result.schema)).toEqual([]);
  });

  it("reads an Optional written as anyOf [type, null] (what Python servers emit)", () => {
    const result = toStrictSchema({
      type: "object",
      properties: { note: { anyOf: [{ type: "string" }, { type: "null" }], title: "Note" } },
      required: ["note"],
    });
    expect(result).toEqual({
      ok: true,
      schema: {
        type: "object",
        additionalProperties: false,
        properties: { note: { type: ["string", "null"] } },
        required: ["note"],
      },
    });
  });

  it("converts nested objects and array items too", () => {
    const result = toStrictSchema({
      $schema: "https://json-schema.org/draft/2020-12/schema",
      type: "object",
      properties: {
        items: {
          type: "array",
          items: { type: "object", properties: { sku: { type: "string" } } },
        },
      },
    });
    expect(result.ok && strictSchemaProblems(result.schema)).toEqual([]);
    expect(result.ok && result.schema).toEqual({
      type: "object",
      additionalProperties: false,
      properties: {
        items: {
          type: ["array", "null"],
          items: {
            type: "object",
            additionalProperties: false,
            properties: { sku: { type: ["string", "null"] } },
            required: ["sku"],
          },
        },
      },
      required: ["items"],
    });
  });

  it("accepts a tool with no arguments", () => {
    expect(toStrictSchema({ type: "object" })).toEqual({
      ok: true,
      schema: { type: "object", additionalProperties: false, properties: {}, required: [] },
    });
  });

  it("refuses what cannot be expressed in the strict subset, saying why", () => {
    const cases: unknown[] = [
      { type: "object", properties: { x: { $ref: "#/defs/x" } } },
      { type: "object", properties: { x: { oneOf: [{ type: "string" }, { type: "integer" }] } } },
      { type: "string" },
      "nope",
    ];
    for (const schema of cases) {
      const result = toStrictSchema(schema);
      expect(result.ok).toBe(false);
      expect(!result.ok && result.problems.length).toBeGreaterThan(0);
    }
  });
});

describe("mcpToolSlug", () => {
  it("joins the server and the tool with a double underscore, in the slug alphabet", () => {
    expect(mcpToolSlug("crm", "get_customer")).toBe("crm__get_customer");
    expect(mcpToolSlug("crm", "Orders.Create-New")).toBe("crm__orders_create_new");
  });

  it("stays within 64 characters", () => {
    const slug = mcpToolSlug("crm", "x".repeat(200));
    expect(slug?.length).toBeLessThanOrEqual(64);
    expect(slug?.startsWith("crm__")).toBe(true);
  });

  it("returns undefined for a tool name with nothing usable", () => {
    expect(mcpToolSlug("crm", "...")).toBeUndefined();
  });
});

describe("isValidMcpServerSlug", () => {
  it("is a skill slug of at most 30 characters, so the tool part has room", () => {
    expect(isValidMcpServerSlug("crm")).toBe(true);
    expect(isValidMcpServerSlug("a".repeat(31))).toBe(false);
    expect(isValidMcpServerSlug("Crm")).toBe(false);
    expect(isValidMcpServerSlug("my__crm")).toBe(false);
  });
});
