import { describe, expect, it } from "vitest";

import type { JsonObject } from "../shared/json";
import { descriptionAdvice, isValidSkillSlug } from "./name";
import { argumentProblems, strictSchemaProblems } from "./schema";

const service: JsonObject = {
  type: "object",
  additionalProperties: false,
  properties: {
    customer: { type: "string", description: "Customer full name" },
    address: { type: "string" },
    kind: { type: "string", enum: ["grua", "bateria", "llanta"] },
    people: { type: "integer" },
    notes: { type: ["string", "null"] },
    tags: { type: "array", items: { type: "string" } },
  },
  required: ["customer", "address", "kind", "people", "notes", "tags"],
};

describe("strictSchemaProblems", () => {
  it("accepts a schema in the strict subset", () => {
    expect(strictSchemaProblems(service)).toEqual([]);
    expect(
      strictSchemaProblems({
        type: "object",
        additionalProperties: false,
        properties: {},
        required: [],
      }),
    ).toEqual([]);
  });

  it("refuses what is outside the subset, saying where", () => {
    const cases: [unknown, string][] = [
      ["x", "must be an object"],
      [{ ...service, additionalProperties: true }, '"additionalProperties" must be false'],
      [{ ...service, required: ["customer"] }, "missing: address"],
      [
        { ...service, required: [...(service["required"] as string[]), "ghost"] },
        "unknown properties",
      ],
      [{ type: "array" }, '"type": "object"'],
      [{ ...service, $schema: "x" }, '"$schema" is not supported'],
      [
        { ...service, properties: { ...(service["properties"] as object), x: { oneOf: [] } } },
        '$.x: "oneOf" is not supported',
      ],
      [
        { ...service, properties: { ...(service["properties"] as object), x: { type: "null" } } },
        'type "null" is not supported',
      ],
      [
        {
          ...service,
          properties: { ...(service["properties"] as object), x: { type: ["string", "number"] } },
        },
        "or a type and",
      ],
      [
        { ...service, properties: { ...(service["properties"] as object), x: { type: "array" } } },
        'needs "items"',
      ],
      [
        {
          ...service,
          properties: { ...(service["properties"] as object), x: { type: "string", enum: [1] } },
        },
        "must be a string",
      ],
    ];
    for (const [schema, expected] of cases) {
      expect(strictSchemaProblems(schema).join(" | ")).toContain(expected);
    }
  });

  it("limits nesting and size", () => {
    let nested: JsonObject = { type: "string" };
    for (let i = 0; i < 6; i += 1) {
      nested = {
        type: "object",
        additionalProperties: false,
        properties: { a: nested },
        required: ["a"],
      };
    }
    expect(strictSchemaProblems(nested).join(" ")).toContain("too deeply nested");
    const many = Object.fromEntries(
      Array.from({ length: 31 }, (_, i) => [`p${String(i)}`, { type: "string" }]),
    );
    const wide = {
      type: "object",
      additionalProperties: false,
      properties: many,
      required: Object.keys(many),
    };
    expect(strictSchemaProblems(wide).join(" ")).toContain("at most 30 properties");
  });
});

describe("argumentProblems", () => {
  const ok = {
    customer: "Ana",
    address: "Calle 1",
    kind: "grua",
    people: 2,
    notes: null,
    tags: ["vip"],
  };

  it("accepts arguments that fit, with null for an optional field", () => {
    expect(argumentProblems(service, ok)).toEqual([]);
  });

  it("names every field that does not fit", () => {
    const bad = {
      customer: 5,
      address: "x",
      kind: "avion",
      people: 1.5,
      notes: 7,
      tags: ["a", 3],
      extra: true,
    };
    const problems = argumentProblems(service, bad).join(" | ");
    for (const part of [
      "$.customer: must be a string",
      '$.kind: must be one of "grua", "bateria", "llanta"',
      "$.people: must be a integer",
      "$.notes: must be a string",
      "$.tags[1]: must be a string",
      "$.extra: is not an allowed field",
    ]) {
      expect(problems).toContain(part);
    }
  });

  it("requires every field, and refuses null where it is not allowed", () => {
    expect(argumentProblems(service, { customer: "Ana" }).join(" ")).toContain(
      "$.address: is required",
    );
    expect(argumentProblems(service, { ...ok, customer: null }).join(" ")).toContain(
      "$.customer: cannot be null",
    );
  });

  it("checks nested objects", () => {
    const schema: JsonObject = {
      type: "object",
      additionalProperties: false,
      properties: {
        place: {
          type: "object",
          additionalProperties: false,
          properties: { city: { type: "string" } },
          required: ["city"],
        },
      },
      required: ["place"],
    };
    expect(argumentProblems(schema, { place: { city: "Cali" } })).toEqual([]);
    expect(argumentProblems(schema, { place: { city: 1, zip: "x" } }).join(" ")).toContain(
      "$.place.city",
    );
  });
});

describe("skill names and descriptions", () => {
  it("accepts lower-case slugs that start with a letter", () => {
    for (const ok of ["crear_servicio", "sos", "a1", "x".repeat(64)])
      expect(isValidSkillSlug(ok)).toBe(true);
    for (const bad of [
      "",
      "a",
      "1abc",
      "Crear",
      "crear-servicio",
      "con espacio",
      "x".repeat(65),
      "sos__crear",
      "ñandú",
    ]) {
      expect(isValidSkillSlug(bad)).toBe(false);
    }
  });

  it("advises on a thin description, and stays quiet on a good one", () => {
    expect(descriptionAdvice("Crea un servicio.")).toHaveLength(1);
    expect(descriptionAdvice("")).toHaveLength(1);
    expect(
      descriptionAdvice(
        "Crea un servicio de asistencia en SOS. Úsala cuando la persona pida una grúa, batería o llanta y ya dé su dirección. No la uses para consultar el estado de un servicio.",
      ),
    ).toEqual([]);
  });
});
