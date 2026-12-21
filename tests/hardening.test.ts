import { describe, expect, it } from "vitest";
import { formatEnvValue, parseEnv, stringifyEnv } from "../src/parse.js";
import { exampleFromSchema, parseSchema, typesFromSchema, validateEnv } from "../src/schema.js";
import { schemaFromEnv } from "../src/init.js";

describe("env parsing round-trip", () => {
  const values = [
    "plain",
    "hello world",
    'say "hi"',
    "a b\\",
    "trailing\\",
    "tab\there",
    "back\\slash",
    'quote\\"inside',
    "#hash",
    "single'quote",
    "  padded  ",
  ];

  it.each(values)("stringifyEnv -> parseEnv preserves %j", (value) => {
    expect(parseEnv(stringifyEnv({ K: value })).K).toBe(value);
  });

  it("unescapes quoted values and keeps unterminated quotes raw", () => {
    expect(parseEnv('A="a\\\\b"').A).toBe("a\\b");
    expect(parseEnv('B="a\\"b"').B).toBe('a"b');
    expect(parseEnv("C='a b'").C).toBe("a b");
    expect(parseEnv('D="unterminated').D).toBe('"unterminated');
  });

  it("treats single-quoted values as literal", () => {
    expect(parseEnv("A='a\\b'").A).toBe("a\\b");
    expect(parseEnv("B='a\\'b'").B).toBe("a\\");
  });

  it("parses an assignment followed by a comment as empty, but keeps a leading hash", () => {
    const env = parseEnv("A= # comment\nB=#value\nC=  # another\n");
    expect(env.A).toBe("");
    expect(env.B).toBe("#value");
    expect(env.C).toBe("");
  });

  it("escapes newlines instead of injecting an assignment", () => {
    const rendered = formatEnvValue("first\nSECOND=1");
    expect(rendered).toBe('"first\\nSECOND=1"');
    const parsed = parseEnv(`K=${rendered}\n`);
    expect(parsed).toEqual({ K: "first\nSECOND=1" });
  });
});

describe("exampleFromSchema hardening", () => {
  it("never emits an assignment from schema text", () => {
    const example = exampleFromSchema({
      name: "demo\nINJECTED_NAME=1",
      fields: {
        A: { type: "string", description: "hello\r\nINJECTED_DESCRIPTION=1" },
        B: { type: "string", default: "x\nINJECTED_DEFAULT=1" },
        C: { type: "enum", values: ["ok\nINJECTED_ENUM=1"] },
        D: { type: "string", default: "has # hash and space" },
      },
    });

    expect(example).not.toMatch(/^INJECTED_/m);
    const parsed = parseEnv(example);
    expect(Object.keys(parsed).sort()).toEqual(["A", "B", "C", "D"]);
    expect(parsed.B).toBe("x\nINJECTED_DEFAULT=1");
    expect(parsed.C).toBe("ok\nINJECTED_ENUM=1");
    expect(parsed.D).toBe("has # hash and space");
  });

  it("generates an example that validates against its own schema", () => {
    const schema = parseSchema({
      fields: {
        REQUIRED: { type: "string" },
        OPTIONAL: { type: "string", required: false },
        EMPTY_DEFAULT: { type: "string", default: "" },
        REQUIRED_ENUM: { type: "enum", values: ["", "prod"] },
        SECRET: { type: "string", secret: true },
        OPTIONAL_SECRET: { type: "string", required: false, secret: true },
      },
    });
    const example = exampleFromSchema(schema);
    const parsed = parseEnv(example);

    // check treats an empty value as missing, so required strings must not be empty.
    expect(parsed.REQUIRED).toBe("change-me");
    expect(parsed.OPTIONAL).toBe("");
    expect(parsed.EMPTY_DEFAULT).toBe("change-me");
    expect(parsed.REQUIRED_ENUM).toBe("prod");
    expect(parsed.SECRET).toBe("change-me");
    expect(parsed.OPTIONAL_SECRET).toBe("change-me");

    const result = validateEnv(parsed, schema);
    expect(result.issues).toEqual([]);
    expect(result.ok).toBe(true);
  });
});

describe("validateEnv value handling", () => {
  it("does not echo malformed JSON back in the issue message", () => {
    const result = validateEnv(
      { J: '{"password": hunter2}' },
      { fields: { J: { type: "json" } } },
    );
    expect(result.ok).toBe(false);
    expect(result.issues[0]?.message).toBe("not valid JSON");
    expect(JSON.stringify(result)).not.toContain("hunter2");
  });

  it("accepts valid JSON", () => {
    const result = validateEnv({ J: '{"a":1}' }, { fields: { J: { type: "json" } } });
    expect(result.ok).toBe(true);
    expect(result.values.J).toEqual({ a: 1 });
  });

  it("rejects whitespace-only numbers", () => {
    const result = validateEnv({ N: "   " }, { fields: { N: { type: "number" } } });
    expect(result.ok).toBe(false);
    expect(result.issues[0]?.message).toBe("not a number");
  });
});

describe("keys that collide with Object.prototype", () => {
  // An object literal's `__proto__:` is special syntax, so build these the way
  // a schema or env file arrives: through JSON.parse.
  const rawSchema = JSON.parse(
    '{"fields":{"__proto__":{"type":"string"},"constructor":{"type":"number"},"hasOwnProperty":{"type":"boolean"}}}',
  );

  it("keeps every field name in the parsed schema", () => {
    const schema = parseSchema(rawSchema);
    expect(Object.keys(schema.fields).sort()).toEqual(["__proto__", "constructor", "hasOwnProperty"]);
    expect(schema.fields["__proto__"]?.type).toBe("string");
    expect(Object.getPrototypeOf(schema.fields)).toBe(Object.prototype);
  });

  it("validates and coerces values for every field name", () => {
    const schema = parseSchema(rawSchema);
    const env = JSON.parse('{"__proto__":"x","constructor":"42","hasOwnProperty":"true"}');
    const result = validateEnv(env, schema);
    expect(result.ok).toBe(true);
    expect(result.issues).toEqual([]);
    expect(Object.keys(result.values).sort()).toEqual(["__proto__", "constructor", "hasOwnProperty"]);
    expect(result.values["__proto__"]).toBe("x");
    expect(result.values.constructor).toBe(42);
    expect(result.values.hasOwnProperty).toBe(true);
  });

  it("does not treat inherited members as assigned values", () => {
    const schema = parseSchema(rawSchema);
    const result = validateEnv({}, schema);
    expect(result.issues.map((issue) => issue.key).sort()).toEqual([
      "__proto__",
      "constructor",
      "hasOwnProperty",
    ]);
    expect(result.issues.every((issue) => issue.message === "missing required variable")).toBe(true);
  });

  it("warns about an undeclared key named like a prototype member", () => {
    const env = JSON.parse('{"toString":"x","__proto__":"y"}');
    const result = validateEnv(env, { fields: {} });
    expect(result.issues.map((issue) => issue.key).sort()).toEqual(["__proto__", "toString"]);
    expect(result.issues.every((issue) => issue.severity === "warning")).toBe(true);
  });

  it("keeps prototype-named assignments in parseEnv without polluting", () => {
    const env = parseEnv("__proto__=x\nconstructor=y\nA=1");
    expect(Object.keys(env)).toEqual(["__proto__", "constructor", "A"]);
    expect(env["__proto__"]).toBe("x");
    expect(env.constructor).toBe("y");
    expect(Object.getPrototypeOf(env)).toBe(Object.prototype);
    expect(({} as Record<string, unknown>).x).toBeUndefined();
  });

  it("generates example and type lines for every field", () => {
    const schema = parseSchema(rawSchema);
    const example = exampleFromSchema(schema);
    expect(example).toContain("__proto__=");
    expect(example).toContain("constructor=");
    const types = typesFromSchema(schema);
    expect(types).toContain("__proto__: string;");
    expect(types).toContain("constructor: number;");
  });

  it("infers a schema from an env file with prototype-named keys", () => {
    const schema = schemaFromEnv("__proto__=x\nconstructor=42\n");
    expect(Object.keys(schema.fields)).toEqual(["__proto__", "constructor"]);
    expect(schema.fields.constructor.type).toBe("number");
  });

  it("converts JSON Schema properties named like prototype members", () => {
    const schema = parseSchema(
      JSON.parse(
        '{"$schema":"https://json-schema.org/draft/2020-12/schema","type":"object","properties":{"__proto__":{"type":"string"},"toString":{"type":"integer"}}}',
      ),
    );
    expect(Object.keys(schema.fields).sort()).toEqual(["__proto__", "toString"]);
    expect(schema.fields.toString.type).toBe("number");
  });

  it("rejects JSON Schema required names that are only inherited", () => {
    expect(() =>
      parseSchema(
        JSON.parse(
          '{"$schema":"https://json-schema.org/draft/2020-12/schema","type":"object","required":["constructor"],"properties":{}}',
        ),
      ),
    ).toThrow(/"required" names "constructor"/);
  });
});

describe("parseSchema metadata validation", () => {
  it("accepts a fully specified field", () => {
    const schema = parseSchema({
      $schema: "https://example.com/schema",
      name: "demo",
      fields: {
        A: { type: "string", required: false, default: "x", secret: true, description: "d" },
        E: { type: "enum", values: ["a", "b"] },
        N: { type: "number", default: "1" },
      },
    });
    expect(schema.name).toBe("demo");
    expect(schema.fields.A.default).toBe("x");
    expect(schema.fields.E.values).toEqual(["a", "b"]);
  });

  const invalid: Array<[string, unknown, RegExp]> = [
    ["non-boolean required", { fields: { X: { type: "string", required: "yes" } } }, /field X: "required" must be a boolean/],
    ["non-boolean secret", { fields: { X: { type: "string", secret: "yes" } } }, /field X: "secret" must be a boolean/],
    ["non-string default", { fields: { X: { type: "string", default: 5 } } }, /field X: "default" must be a string/],
    ["non-string description", { fields: { X: { type: "string", description: 5 } } }, /field X: "description" must be a string/],
    ["enum without values", { fields: { X: { type: "enum" } } }, /field X \(enum\) needs a non-empty "values" array/],
    ["empty enum values", { fields: { X: { type: "enum", values: [] } } }, /field X \(enum\) needs a non-empty "values" array/],
    ["non-array values", { fields: { X: { type: "enum", values: "a" } } }, /field X: "values" must be an array of strings/],
    ["non-string enum value", { fields: { X: { type: "enum", values: [1] } } }, /field X: "values" must be an array of strings/],
    ["duplicate enum values", { fields: { X: { type: "enum", values: ["a", "a"] } } }, /field X \(enum\) has duplicate "values"/],
    ["enum value with an unpaired surrogate", { fields: { X: { type: "enum", values: ["a", "\uD800"] } } }, /field X: "values\[1\]" contains an unpaired surrogate/],
    ["default with an unpaired surrogate", { fields: { X: { type: "string", default: "\uDC00" } } }, /field X: "default" contains an unpaired surrogate/],
    ["values on a non-enum", { fields: { X: { type: "string", values: ["a"] } } }, /field X: "values" is only allowed for enum fields/],
    ["unknown field property", { fields: { X: { type: "string", requird: false } } }, /field X: unknown property "requird"/],
    ["invalid number default", { fields: { X: { type: "number", default: "abc" } } }, /field X: invalid default \(not a number\)/],
    ["enum default outside values", { fields: { X: { type: "enum", values: ["a"], default: "b" } } }, /field X: invalid default/],
    ["invalid json default", { fields: { X: { type: "json", default: "{nope" } } }, /field X: invalid default \(not valid JSON\)/],
    ["invalid url default", { fields: { X: { type: "url", default: "javascript:alert(1)" } } }, /field X: invalid default/],
    ["non-string name", { name: 5, fields: {} }, /"name" must be a string/],
    ["non-string $schema", { $schema: 5, fields: {} }, /"\$schema" must be a string/],
  ];

  it.each(invalid)("rejects %s", (_label, raw, message) => {
    expect(() => parseSchema(raw)).toThrow(message);
  });
});
