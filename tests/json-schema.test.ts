import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { run } from "../src/cli.js";
import { loadSchema } from "../src/project.js";
import { exampleFromSchema, parseSchema, typesFromSchema, validateEnv } from "../src/schema.js";

const draft = "https://json-schema.org/draft/2020-12/schema";

const full = {
  $schema: draft,
  title: "api",
  type: "object",
  required: ["DATABASE_URL"],
  properties: {
    PORT: { type: "integer", default: 3000, description: "HTTP port" },
    DATABASE_URL: { type: "string", format: "uri" },
    NODE_ENV: { type: "string", enum: ["development", "test", "production"] },
    DEBUG: { type: "boolean", default: false },
    EMAIL: { type: "string", format: "email" },
    CONFIG: { type: "object", default: { retries: 2 } },
    TAGS: { type: "array" },
    TOKEN: { type: "string", writeOnly: true },
    OPTIONAL: { type: "string" },
  },
};

describe("standard JSON Schema import", () => {
  it("maps types, formats, required, defaults, and metadata", () => {
    const schema = parseSchema(full);

    expect(schema.name).toBe("api");
    expect(schema.fields.PORT).toMatchObject({
      type: "number",
      required: false,
      default: "3000",
      description: "HTTP port",
    });
    expect(schema.fields.DATABASE_URL).toMatchObject({ type: "url", required: true });
    expect(schema.fields.NODE_ENV).toMatchObject({
      type: "enum",
      values: ["development", "test", "production"],
    });
    expect(schema.fields.DEBUG).toMatchObject({ type: "boolean", default: "false" });
    expect(schema.fields.EMAIL.type).toBe("email");
    expect(schema.fields.CONFIG).toMatchObject({ type: "json", default: '{"retries":2}' });
    expect(schema.fields.TAGS.type).toBe("json");
    expect(schema.fields.TOKEN.secret).toBe(true);
    expect(schema.fields.OPTIONAL.required).toBe(false);
  });

  it("validates imported schemas with the normal engine", () => {
    const schema = parseSchema(full);
    expect(validateEnv({ DATABASE_URL: "postgres://user:pass@localhost:5432/app" }, schema).ok).toBe(true);
    expect(validateEnv({}, schema).ok).toBe(false);
  });

  it("keeps JSON Schema integer a whole number", () => {
    const schema = parseSchema({ type: "object", properties: { N: { type: "integer" } } });
    expect(schema.fields.N).toMatchObject({ type: "number", integer: true });
    expect(validateEnv({ N: "3" }, schema).ok).toBe(true);
    expect(validateEnv({ N: "3.5" }, schema)).toMatchObject({
      ok: false,
      issues: [{ key: "N", message: "not an integer", severity: "error" }],
    });
    expect(exampleFromSchema(schema)).toContain("N=0");
  });

  it("generates an integer example inside fractional bounds", () => {
    const schema = parseSchema({
      type: "object",
      properties: { N: { type: "integer", minimum: 3.2, maximum: 9.8 } },
    });
    const example = exampleFromSchema(schema);
    expect(example).toMatch(/^N=(\d+)$/m);
    const value = Number(/^N=(\d+)$/m.exec(example)![1]);
    expect(value).toBeGreaterThanOrEqual(3.2);
    expect(value).toBeLessThanOrEqual(9.8);
  });

  it("keeps the generated example and types working", () => {
    const schema = parseSchema(full);
    const example = exampleFromSchema(schema);
    expect(example).toContain("PORT=3000");
    expect(example).toContain("DATABASE_URL=");
    const types = typesFromSchema(schema);
    expect(types).toContain("PORT: number");
    expect(types).toContain('NODE_ENV?: "development" | "test" | "production"');
    expect(types).toContain("CONFIG: unknown");
  });

  it("detects JSON Schema without $schema when properties are present", () => {
    const schema = parseSchema({ type: "object", properties: { A: { type: "string" } } });
    expect(schema.fields.A.type).toBe("string");
  });

  it("only trusts a real json-schema.org host in $schema", () => {
    expect(parseSchema({ $schema: draft, type: "object", properties: {} }).fields).toEqual({});
    expect(
      parseSchema({ $schema: "https://sub.json-schema.org/draft/2020-12/schema", type: "object", properties: {} }).fields,
    ).toEqual({});
    // A path that merely contains the name is not the dialect identifier, so
    // the document is read as a native schema (which then has no fields).
    for (const $schema of [
      "https://example.com/json-schema.org",
      "https://json-schema.org.example.com/schema",
    ]) {
      expect(() => parseSchema({ $schema }), $schema).toThrow(/missing "fields"/);
    }
  });

  it("leaves native envsentinel schemas alone when fields is present", () => {
    const schema = parseSchema({
      fields: { A: { type: "number" } },
      properties: { B: { type: "string" } },
    });
    expect(schema.fields.A.type).toBe("number");
    expect(schema.fields.B).toBeUndefined();
  });

  it("supports nullable type arrays, const, and x-envsentinel metadata", () => {
    const schema = parseSchema({
      type: "object",
      properties: {
        A: { type: ["string", "null"] },
        MODE: { const: "prod" },
        KEY: { type: "string", "x-envsentinel": { secret: true } },
      },
    });
    expect(schema.fields.A.type).toBe("string");
    expect(schema.fields.MODE).toMatchObject({ type: "enum", values: ["prod"] });
    expect(schema.fields.KEY.secret).toBe(true);
  });

  it("keeps the non-null members of a nullable enum", () => {
    const schema = parseSchema({
      type: "object",
      properties: {
        NODE_ENV: { type: ["string", "null"], enum: ["development", "test", null] },
      },
    });
    expect(schema.fields.NODE_ENV).toMatchObject({
      type: "enum",
      values: ["development", "test"],
    });
    expect(validateEnv({ NODE_ENV: "test" }, schema).ok).toBe(true);
  });

  it("rejects an enum or const that is only null", () => {
    expect(() => parseSchema({ type: "object", properties: { A: { enum: [null] } } })).toThrow(
      /"enum" allows only null/,
    );
    expect(() => parseSchema({ type: "object", properties: { A: { const: null } } })).toThrow(
      /"const" is null/,
    );
  });

  it("de-duplicates mixed-type enum members after stringification", () => {
    const schema = parseSchema({ type: "object", properties: { A: { enum: [1, "1"] } } });
    expect(schema.fields.A).toMatchObject({ type: "enum", values: ["1"] });
  });

  it("does not apply string keywords to non-string enum members", () => {
    const schema = parseSchema({
      type: "object",
      properties: { A: { enum: [1, 2], minLength: 2 } },
    });
    expect(schema.fields.A.minLength).toBeUndefined();
    expect(validateEnv({ A: "1" }, schema).ok).toBe(true);
  });

  it("filters string enum members by the string keywords", () => {
    const schema = parseSchema({
      type: "object",
      properties: {
        A: { enum: ["a", "bb"], minLength: 2 },
        B: { enum: ["a", 1], minLength: 2 },
      },
    });
    expect(schema.fields.A.values).toEqual(["bb"]);
    expect(schema.fields.B.values).toEqual(["1"]);
    expect(validateEnv({ A: "bb", B: "1" }, schema).ok).toBe(true);
  });

  it("counts enum member length in characters, not UTF-16 code units", () => {
    // JSON Schema defines a string's length as its number of characters:
    // "😀" is one character even though it is two UTF-16 code units.
    const schema = parseSchema({
      type: "object",
      properties: { A: { enum: ["😀", "😀ok"], maxLength: 1 } },
    });
    expect(schema.fields.A.values).toEqual(["😀"]);
    expect(validateEnv({ A: "😀" }, schema).ok).toBe(true);
  });

  it("keeps a mixed-type enum member that a string keyword rejects", () => {
    const schema = parseSchema({
      type: "object",
      properties: { A: { enum: [1, "1"], minLength: 2 } },
    });
    expect(schema.fields.A.values).toEqual(["1"]);
    expect(validateEnv({ A: "1" }, schema).ok).toBe(true);
  });

  it("applies const and enum together", () => {
    const schema = parseSchema({
      type: "object",
      properties: { A: { enum: ["a", "b"], const: "a" } },
    });
    expect(schema.fields.A.values).toEqual(["a"]);
    expect(validateEnv({ A: "b" }, schema).ok).toBe(false);
    expect(() =>
      parseSchema({ type: "object", properties: { A: { enum: ["a"], const: "b" } } }),
    ).toThrow(/"const" is not one of the "enum" values/);
  });

  it("rejects $dynamicRef instead of silently ignoring it", () => {
    expect(() =>
      parseSchema({
        $schema: draft,
        type: "object",
        properties: { A: { $dynamicRef: "#meta" } },
      }),
    ).toThrow(/"\$dynamicRef" is not supported/);
    expect(() =>
      parseSchema({ $schema: draft, $recursiveRef: "#" }),
    ).toThrow(/"\$recursiveRef" is not supported/);
  });

  it("supports boolean property schemas", () => {
    const schema = parseSchema({
      type: "object",
      required: ["A"],
      properties: { A: true, B: true },
    });
    expect(schema.fields.A).toMatchObject({ type: "string", required: true });
    expect(schema.fields.B).toMatchObject({ type: "string", required: false });
    expect(() => parseSchema({ type: "object", properties: { C: false } })).toThrow(
      /boolean schema "false"/,
    );
  });

  it("imports through loadSchema from a schema file", () => {
    const dir = mkdtempSync(join(tmpdir(), "envsentinel-json-schema-"));
    writeFileSync(join(dir, "env.schema.json"), JSON.stringify(full));
    expect(loadSchema(dir).schema.fields.DATABASE_URL.type).toBe("url");
  });

  it("runs the CLI end to end with an imported schema", () => {
    const dir = mkdtempSync(join(tmpdir(), "envsentinel-json-schema-cli-"));
    writeFileSync(join(dir, "env.schema.json"), JSON.stringify(full));
    writeFileSync(join(dir, ".env"), "DATABASE_URL=https://db.local\nPORT=4000\n");

    const log = console.log;
    console.log = () => {};
    try {
      expect(run(["check"], dir)).toBe(0);
      expect(run(["example", "-o", ".env.example"], dir)).toBe(0);
      expect(run(["types", "-o", "env.d.ts"], dir)).toBe(0);
    } finally {
      console.log = log;
    }
    expect(readFileSync(join(dir, ".env.example"), "utf8")).toContain("DATABASE_URL=");
    expect(readFileSync(join(dir, "env.d.ts"), "utf8")).toContain("export interface Env");
  });

  it("infers json for object and array properties without an explicit type", () => {
    const schema = parseSchema({
      type: "object",
      properties: {
        OBJ: { properties: { A: { type: "string" } } },
        ARR: { items: { type: "number" } },
      },
    });
    expect(schema.fields.OBJ.type).toBe("json");
    expect(schema.fields.ARR.type).toBe("json");
  });

  it("imports pattern for strings and ignores assertions envsentinel cannot enforce", () => {
    const schema = parseSchema({
      type: "object",
      properties: {
        A: { type: "string", pattern: "^x+$" },
        PORT: { type: "integer", exclusiveMinimum: 0 },
      },
    });
    expect(schema.fields.A).toMatchObject({ type: "string", pattern: "^x+$" });
    expect(validateEnv({ A: "xx" }, schema).ok).toBe(true);
    expect(validateEnv({ A: "y" }, schema).ok).toBe(false);
    // exclusiveMinimum has no envsentinel equivalent and is not guessed.
    expect(schema.fields.PORT.min).toBeUndefined();
  });

  it("imports minimum/maximum and minLength/maxLength where JSON Schema applies them", () => {
    const schema = parseSchema({
      type: "object",
      properties: {
        PORT: { type: "integer", minimum: 1, maximum: 65535 },
        NAME: { type: "string", minLength: 2, maxLength: 4 },
        URL: { type: "string", format: "uri", minLength: 10 },
        MODE: { type: "string", enum: ["dev", "production"], minLength: 3 },
        DEBUG: { type: "boolean", minLength: 2 },
        CONFIG: { type: "object", minLength: 2 },
      },
    });
    expect(schema.fields.PORT).toMatchObject({ min: 1, max: 65535 });
    expect(schema.fields.NAME).toMatchObject({ minLength: 2, maxLength: 4 });
    expect(schema.fields.URL).toMatchObject({ type: "url", minLength: 10 });
    expect(schema.fields.MODE).toMatchObject({ type: "enum", values: ["dev", "production"] });
    // The enum members carry the length keywords, so the field does not.
    expect(schema.fields.MODE.minLength).toBeUndefined();
    // JSON Schema applies length keywords to strings only.
    expect(schema.fields.DEBUG.minLength).toBeUndefined();
    expect(schema.fields.CONFIG.minLength).toBeUndefined();

    expect(
      validateEnv({ PORT: "80", NAME: "abc", URL: "https://example.com", MODE: "dev" }, schema).ok,
    ).toBe(true);
    expect(
      validateEnv({ PORT: "0", NAME: "abc", URL: "https://example.com", MODE: "dev" }, schema).issues
        .map((issue) => issue.message),
    ).toContain("less than 1");
    expect(validateEnv({ PORT: "80", NAME: "abc", URL: "https://a", MODE: "dev" }, schema).ok).toBe(false);
  });

  it("rejects a malformed imported bound", () => {
    expect(() =>
      parseSchema({ type: "object", properties: { A: { type: "number", minimum: "1" } } }),
    ).toThrow(/"minimum" must be a finite number/);
    expect(() =>
      parseSchema({ type: "object", properties: { A: { type: "string", minLength: -1 } } }),
    ).toThrow(/"minLength" must be a non-negative integer/);
  });

  it("applies minimum/maximum to the numeric members of an enum", () => {
    const schema = parseSchema({
      type: "object",
      properties: {
        N: { type: "integer", enum: [1, 5], minimum: 3, maximum: 10 },
        M: { enum: [1, "1"], minimum: 3 },
        B: { enum: [true], minimum: 3 },
      },
    });
    expect(schema.fields.N).toMatchObject({ type: "enum", values: ["5"] });
    // The string member "1" is not a number, so the bound does not apply to it.
    expect(schema.fields.M).toMatchObject({ type: "enum", values: ["1"] });
    expect(schema.fields.B).toMatchObject({ type: "enum", values: ["true"] });
    expect(validateEnv({ N: "1" }, schema).ok).toBe(false);
    expect(validateEnv({ N: "5" }, schema).ok).toBe(true);
  });

  it("rejects an enum whose members all violate the numeric bounds", () => {
    expect(() =>
      parseSchema({ type: "object", properties: { A: { enum: [1, 2], minimum: 3 } } }),
    ).toThrow(/no enum member satisfies the keywords/);
    expect(() =>
      parseSchema({ type: "object", properties: { A: { enum: [1], minimum: "3" } } }),
    ).toThrow(/"minimum" must be a finite number/);
  });

  it("does not apply pattern to non-string properties", () => {
    // JSON Schema defines pattern for strings only; the number field keeps
    // its previous behavior.
    const schema = parseSchema({
      type: "object",
      properties: { PORT: { type: "integer", pattern: "^\\d{4}$" } },
    });
    expect(schema.fields.PORT.pattern).toBeUndefined();
    expect(validateEnv({ PORT: "30" }, schema).ok).toBe(true);
  });

  it("rejects a non-string pattern", () => {
    expect(() =>
      parseSchema({ type: "object", properties: { A: { type: "string", pattern: 5 } } }),
    ).toThrow(/"pattern" must be a string/);
  });

  it("rejects an invalid pattern whatever the property type", () => {
    // An enum field consumes its pattern into the values, but a broken one is
    // still a schema error: it must not disappear only because the field is enum.
    for (const property of [
      { type: "string", pattern: "(" },
      { type: "string", enum: ["a"], pattern: "(" },
      { type: "integer", enum: [1], pattern: "(" },
    ]) {
      expect(() =>
        parseSchema({ type: "object", properties: { A: property } }),
      ).toThrow(/invalid "pattern"/);
    }
  });

  it("resolves local $ref pointers from $defs and definitions", () => {
    const schema = parseSchema({
      $schema: draft,
      type: "object",
      required: ["TOKEN"],
      $defs: {
        secret: { type: "string", writeOnly: true, description: "shared secret" },
        port: { type: "integer", default: 3000 },
      },
      definitions: { flag: { type: "boolean" } },
      properties: {
        TOKEN: { $ref: "#/$defs/secret" },
        PORT: { $ref: "#/$defs/port" },
        DEBUG: { $ref: "#/definitions/flag" },
      },
    });
    expect(schema.fields.TOKEN).toMatchObject({
      type: "string",
      secret: true,
      required: true,
      description: "shared secret",
    });
    expect(schema.fields.PORT).toMatchObject({ type: "number", default: "3000" });
    expect(schema.fields.DEBUG.type).toBe("boolean");
  });

  it("follows chained refs and merges sibling keywords over the target", () => {
    const schema = parseSchema({
      type: "object",
      $defs: {
        base: { type: "string", description: "base" },
        alias: { $ref: "#/$defs/base" },
      },
      properties: { A: { $ref: "#/$defs/alias", description: "override" } },
    });
    expect(schema.fields.A).toMatchObject({ type: "string", description: "override" });
  });

  it("supports a root $ref", () => {
    const schema = parseSchema({
      $schema: draft,
      $ref: "#/$defs/root",
      $defs: { root: { type: "object", properties: { A: { type: "string" } } } },
    });
    expect(schema.fields.A.type).toBe("string");
  });

  it("keeps both sides when a root $ref has sibling properties and required", () => {
    const schema = parseSchema({
      $schema: draft,
      $ref: "#/$defs/base",
      $defs: {
        base: { type: "object", properties: { A: { type: "string" } }, required: ["A"] },
      },
      properties: { B: { type: "number" } },
      required: ["B"],
      title: "merged",
    });
    expect(Object.keys(schema.fields)).toEqual(["A", "B"]);
    expect(schema.fields.A.required).toBe(true);
    expect(schema.fields.B).toMatchObject({ type: "number", required: true });
    expect(schema.name).toBe("merged");
  });

  it("rejects a $ref whose target and sibling define one property differently", () => {
    expect(() =>
      parseSchema({
        $schema: draft,
        $ref: "#/$defs/base",
        $defs: { base: { type: "object", properties: { A: { type: "string" } } } },
        properties: { A: { type: "number" } },
      }),
    ).toThrow(/"\$ref" target and its sibling both define property "A"/);
    // Identical definitions merge without an error.
    const schema = parseSchema({
      $schema: draft,
      $ref: "#/$defs/base",
      $defs: { base: { type: "object", properties: { A: { type: "string" } } } },
      properties: { A: { type: "string" } },
    });
    expect(schema.fields.A.type).toBe("string");
  });

  it("decodes escaped and percent-encoded pointer tokens", () => {
    const schema = parseSchema({
      type: "object",
      $defs: {
        "a/b": { type: "string" },
        "c~d": { type: "number" },
        "e f": { type: "boolean" },
      },
      properties: {
        SLASH: { $ref: "#/$defs/a~1b" },
        TILDE: { $ref: "#/$defs/c~0d" },
        SPACE: { $ref: "#/$defs/e%20f" },
      },
    });
    expect(schema.fields.SLASH.type).toBe("string");
    expect(schema.fields.TILDE.type).toBe("number");
    expect(schema.fields.SPACE.type).toBe("boolean");
  });

  it("merges siblings over a boolean true schema", () => {
    const schema = parseSchema({
      type: "object",
      $defs: { any: true },
      properties: { A: { $ref: "#/$defs/any", description: "free form" } },
    });
    expect(schema.fields.A).toMatchObject({ type: "string", description: "free form" });
  });

  it("rejects a $ref fragment that is not a JSON pointer", () => {
    expect(() =>
      parseSchema({
        type: "object",
        properties: { PORT: { $ref: "#port" } },
        $defs: { port: { $anchor: "port", type: "integer" } },
      }),
    ).toThrow(/unsupported "\$ref" fragment/);
    expect(() =>
      parseSchema({ type: "object", properties: { A: { $ref: "#foo/bar" } } }),
    ).toThrow(/unsupported "\$ref" fragment/);
  });

  it("rejects unresolved, circular, external, and non-schema refs", () => {
    expect(() =>
      parseSchema({ type: "object", properties: { A: { $ref: "#/$defs/missing" } } }),
    ).toThrow(/unresolved "\$ref"/);
    expect(() =>
      parseSchema({
        type: "object",
        $defs: { A: { $ref: "#/$defs/B" }, B: { $ref: "#/$defs/A" } },
        properties: { A: { $ref: "#/$defs/A" } },
      }),
    ).toThrow(/circular "\$ref"/);
    expect(() =>
      parseSchema({ type: "object", properties: { A: { $ref: "https://example.com/a.json" } } }),
    ).toThrow(/only local "\$ref" pointers are supported/);
    expect(() =>
      parseSchema({ type: "object", properties: { A: { $ref: 5 } } }),
    ).toThrow(/"\$ref" must be a string/);
    expect(() =>
      parseSchema({ type: "object", properties: { A: { $ref: "#/%zz" } } }),
    ).toThrow(/invalid "\$ref" pointer/);
    expect(() =>
      parseSchema({ type: "object", $defs: { n: 5 }, properties: { A: { $ref: "#/$defs/n" } } }),
    ).toThrow(/field A must be an object/);
    expect(() =>
      parseSchema({ type: "object", $defs: { none: false }, properties: { A: { $ref: "#/$defs/none" } } }),
    ).toThrow(/boolean schema "false"/);
    expect(() =>
      parseSchema({
        type: "object",
        $defs: { none: false },
        properties: { A: { $ref: "#/$defs/none", description: "x" } },
      }),
    ).toThrow(/allows no value/);
  });

  const invalid: Array<[string, unknown, RegExp]> = [
    [
      "external $ref",
      { $schema: draft, type: "object", properties: { A: { $ref: "https://example.com/schema.json" } } },
      /only local "\$ref" pointers are supported/,
    ],
    [
      "root composition",
      { $schema: draft, type: "object", allOf: [{ properties: { A: { type: "string" } } }] },
      /"allOf" is not supported/,
    ],
    ["required without a property", { type: "object", required: ["A"], properties: {} }, /"required" names "A"/],
    [
      "multiple non-null types",
      { type: "object", properties: { A: { type: ["string", "number"] } } },
      /multiple types are not supported/,
    ],
    [
      "multiple root types",
      { type: ["object", "string"], properties: {} },
      /expected "type": "object" at the root/,
    ],
    [
      "empty property type",
      { type: "object", properties: { A: { type: [] } } },
      /"type" must include a non-null type/,
    ],
    [
      "object enum value",
      { type: "object", properties: { A: { enum: [{ a: 1 }] } } },
      /enum values must be strings, numbers, or booleans/,
    ],
    [
      "unsupported property type",
      { type: "object", properties: { A: { type: "date" } } },
      /unsupported type "date"/,
    ],
    [
      "non-object properties",
      { $schema: draft, type: "object", properties: [] },
      /"properties" must be an object/,
    ],
    [
      "non-string root type",
      { $schema: draft, type: 5 },
      /"type" must be a string or an array of strings at the root/,
    ],
    [
      "non-string property type",
      { $schema: draft, type: "object", properties: { A: { type: [5] } } },
      /"type" must be a string or an array of strings/,
    ],
    [
      "non-array required",
      { $schema: draft, type: "object", required: "A", properties: { A: { type: "string" } } },
      /"required" must be an array of strings/,
    ],
    [
      "invalid property name",
      { $schema: draft, type: "object", properties: { "bad-key": { type: "string" } } },
      /invalid field name "bad-key"/,
    ],
    [
      "non-object root",
      { $schema: draft, type: "string" },
      /expected "type": "object" at the root/,
    ],
  ];

  it.each(invalid)("rejects %s", (_label, raw, message) => {
    expect(() => parseSchema(raw)).toThrow(message);
  });
});
