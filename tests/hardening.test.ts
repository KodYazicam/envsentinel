import { describe, expect, it } from "vitest";
import { formatEnvValue, parseEnv, stringifyEnv } from "../src/parse.js";
import { exampleFromSchema, parseSchema, validateEnv } from "../src/schema.js";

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
    ["non-array values", { fields: { X: { type: "enum", values: "a" } } }, /field X: "values" must be an array of strings/],
    ["non-string enum value", { fields: { X: { type: "enum", values: [1] } } }, /field X: "values" must be an array of strings/],
    ["duplicate enum values", { fields: { X: { type: "enum", values: ["a", "a"] } } }, /field X \(enum\) has duplicate "values"/],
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
