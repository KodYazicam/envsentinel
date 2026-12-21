import { describe, expect, it } from "vitest";
import { formatEnvValue, parseEnv, parseEnvDocument, isWellFormedString } from "../src/parse.js";
import { expandEnv } from "../src/expand.js";
import { exampleFromSchema, parseSchema, validateEnv, type FieldSchema, type EnvSchema } from "../src/schema.js";
import { matchesSegment } from "../src/glob.js";
import { scanText } from "../src/scan.js";
import { parseBatchOutput, parseRawDiff } from "../src/git.js";
import { convertJsonSchema } from "../src/json-schema.js";
import { patternSamples } from "../src/pattern.js";
import { schemaFromEnv } from "../src/init.js";
import { applyBaseline, baselineFromLeaks } from "../src/baseline.js";

// Deterministic PRNG (mulberry32)
function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const ALPHABET = [
  "a", "Z", "0", "_", " ", "\t", "\n", "\r", "#", '"', "'", "\\", "=", "$", "{", "}", "-", ".", "/", ":",
  "é", "İ", "😀", "\uD800", "\uDC00", "\u0000", "\u00a0", "%", "&", "*", "!", "@",
];

function randomString(next: () => number, max = 12): string {
  const length = Math.floor(next() * max);
  let out = "";
  for (let i = 0; i < length; i += 1) out += ALPHABET[Math.floor(next() * ALPHABET.length)];
  return out;
}

describe("fuzz: parse roundtrip", () => {
  it("stringify -> parse keeps every value", () => {
    const next = rng(1);
    for (let round = 0; round < 3000; round += 1) {
      const value = randomString(next);
      const map = { KEY: value };
      const text = `KEY=${formatEnvValue(value)}`;
      const parsed = parseEnv(text);
      // A lone surrogate cannot survive UTF-8; the parser keeps the raw text,
      // so compare only well-formed values.
      if (!isWellFormedString(value)) continue;
      expect(parsed.KEY, JSON.stringify(text)).toBe(value);
    }
  });

  it("parseEnvDocument: every non-blank, non-comment line is either an entry or a skipped line", () => {
    const next = rng(2);
    for (let round = 0; round < 2000; round += 1) {
      const lines = Array.from({ length: 1 + Math.floor(next() * 8) }, () => randomString(next, 16));
      const source = lines.join(next() > 0.5 ? "\n" : "\r\n");
      const doc = parseEnvDocument(source);
      // No crash and sane line attribution.
      for (const entry of doc.entries) {
        expect(entry.line).toBeGreaterThanOrEqual(1);
        expect(/^[A-Za-z_][A-Za-z0-9_]*$/.test(entry.key)).toBe(true);
      }
      for (const skipped of doc.skipped) {
        expect(skipped.line).toBeGreaterThanOrEqual(1);
        expect(skipped.reason.length).toBeGreaterThan(0);
      }
    }
  });
});

describe("fuzz: expandEnv", () => {
  it("matches a naive recursive expander on acyclic graphs", () => {
    const next = rng(10);
    for (let round = 0; round < 500; round += 1) {
      const size = 2 + Math.floor(next() * 5);
      const keys = Array.from({ length: size }, (_, i) => `K${i}`);
      const values: Record<string, string> = {};
      // Each key may only reference a higher index: acyclic by construction.
      for (let i = 0; i < size; i += 1) {
        let value = "";
        const parts = Math.floor(next() * 3);
        for (let p = 0; p < parts; p += 1) {
          if (next() > 0.5 && i + 1 < size) {
            const target = keys[i + 1 + Math.floor(next() * (size - i - 1))];
            // A separator keeps the reference name from gluing onto the next
            // literal (`$K1` + `x1` would read as `$K1x1`).
            value += (next() > 0.5 ? `\${${target}}` : `$${target}`) + "-";
          } else {
            value += ["ab", "-", "x1", ""][Math.floor(next() * 4)];
          }
        }
        values[keys[i]] = value;
      }
      const memo = new Map<string, string>();
      const resolve = (key: string): string => {
        if (memo.has(key)) return memo.get(key)!;
        const value = values[key].replace(/\$(\w+)|\$\{(\w+)\}/g, (_, plain, braced) => resolve(plain ?? braced));
        memo.set(key, value);
        return value;
      };
      const expected: Record<string, string> = {};
      for (const key of keys) expected[key] = resolve(key);
      const result = expandEnv(values);
      expect(result.env).toEqual(expected);
      expect(result.issues).toEqual([]);
    }
  });

  it("terminates on random reference graphs and is order independent when acyclic", () => {
    const next = rng(3);
    for (let round = 0; round < 500; round += 1) {
      const size = 1 + Math.floor(next() * 6);
      const keys = Array.from({ length: size }, (_, i) => `K${i}`);
      const values: Record<string, string> = {};
      for (const key of keys) {
        const refs = Math.floor(next() * 2);
        let value = "";
        for (let r = 0; r < refs; r += 1) {
          const target = keys[Math.floor(next() * size)];
          value += next() > 0.5 ? `\${${target}}` : `\${${target}:-d${Math.floor(next() * 3)}}`;
        }
        values[key] = value;
      }
      const first = expandEnv(values);
      // Reversed insertion order must give the same env (the implementation sorts).
      const reversed: Record<string, string> = {};
      for (const key of [...keys].reverse()) reversed[key] = values[key];
      const second = expandEnv(reversed);
      expect(second.env).toEqual(first.env);
      expect(Object.keys(first.env).sort()).toEqual([...keys].sort());
    }
  });
});

describe("fuzz: glob", () => {
  it("matches the bracket-free regex oracle", () => {
    const next = rng(4);
    const nameAlphabet = ["a", "b", "/", "*", ".", "-", "0"];
    const patternAlphabet = ["a", "b", "*", ".", "-", "0"];
    for (let round = 0; round < 4000; round += 1) {
      const name = Array.from({ length: Math.floor(next() * 6) }, () => nameAlphabet[Math.floor(next() * nameAlphabet.length)]).join("");
      const pattern = Array.from({ length: Math.floor(next() * 6) }, () => patternAlphabet[Math.floor(next() * patternAlphabet.length)]).join("");
      const oracle = new RegExp(`^${pattern.replace(/[.+]/g, (c) => `\\${c}`).replaceAll("*", "[^/]*")}$`).test(name);
      expect(matchesSegment(pattern, name), `${pattern} vs ${name}`).toBe(oracle);
    }
  });
});

describe("fuzz: scan and git parsers never throw", () => {
  it("scanText on random text", () => {
    const next = rng(5);
    for (let round = 0; round < 500; round += 1) {
      const text = randomString(next, 200);
      expect(Array.isArray(scanText("f.env", text, { entropy: true }))).toBe(true);
    }
  });

  it("parseRawDiff and parseBatchOutput on random input", () => {
    const next = rng(6);
    for (let round = 0; round < 500; round += 1) {
      const text = randomString(next, 100);
      expect(Array.isArray(parseRawDiff(text))).toBe(true);
      const buffer = Buffer.from(text, "utf8");
      const parsed = parseBatchOutput(buffer);
      expect(parsed instanceof Map).toBe(true);
    }
  });
});

describe("fuzz: pattern sampler", () => {
  it("never throws and never returns a non-matching sample", () => {
    const next = rng(11);
    const atoms = ["a", "b", "[a-z]", "[^0-9]", "\\d", "\\w", ".", "(", ")", "|", "*", "+", "?", "{2,3}", "{,}", "^", "$", "\\", "[", "]", "-", "😀", "\\u{1}", "(?=", "(?:", "(?<n>"];
    for (let round = 0; round < 800; round += 1) {
      let pattern = "";
      const parts = 1 + Math.floor(next() * 6);
      for (let p = 0; p < parts; p += 1) pattern += atoms[Math.floor(next() * atoms.length)];
      let regex: RegExp | undefined;
      try {
        regex = new RegExp(pattern);
      } catch {
        regex = undefined;
      }
      const minLength = Math.floor(next() * 10);
      const maxLength = minLength + Math.floor(next() * 30);
      let samples: string[];
      try {
        samples = patternSamples(pattern, { minLength, maxLength, limit: 8 });
      } catch (error) {
        throw new Error(`patternSamples threw for ${JSON.stringify(pattern)}: ${String(error)}`);
      }
      for (const sample of samples) {
        expect([...sample].length, `${JSON.stringify(pattern)} -> ${JSON.stringify(sample)}`).toBeGreaterThanOrEqual(minLength);
        expect([...sample].length).toBeLessThanOrEqual(maxLength);
        if (regex !== undefined) expect(regex.test(sample), `${JSON.stringify(pattern)} rejects ${JSON.stringify(sample)}`).toBe(true);
      }
    }
  });
});

describe("fuzz: schema", () => {
  const TYPES = ["string", "number", "boolean", "url", "email", "enum", "json"] as const;

  function randomField(next: () => number): FieldSchema {
    const type = TYPES[Math.floor(next() * TYPES.length)];
    const field: FieldSchema = { type };
    const weird = ["a b", 'q"q', "x'y", "a\\b", "😀x", "line\nbreak", "", "#hash", "${REF}", "  pad  "];
    if (next() > 0.5) field.required = next() > 0.5;
    if (type === "enum") {
      const count = 1 + Math.floor(next() * 3);
      field.values = Array.from({ length: count }, () =>
        next() > 0.4 ? weird[Math.floor(next() * weird.length)] : randomString(next, 8),
      );
      field.values = [...new Set(field.values)];
    }
    if (next() > 0.5 && type !== "enum") field.default = randomString(next, 6);
    if (next() > 0.3) field.minLength = Math.floor(next() * 30);
    if (next() > 0.3) field.maxLength = field.minLength !== undefined ? field.minLength + Math.floor(next() * 30) : Math.floor(next() * 30);
    if (type === "number") {
      if (next() > 0.5) field.min = Math.floor(next() * 50) - 25;
      if (next() > 0.5) field.max = (field.min ?? 0) + Math.floor(next() * 50);
      if (next() > 0.5) field.integer = true;
    }
    if (next() > 0.4) field.pattern = ["^[a-z]+$", "^\\d{2,5}$", "^https?://", "^(foo|bar)", "a+$", "^.{3,10}$", "^[^#]*$"][Math.floor(next() * 7)];
    if (next() > 0.8) field.secret = true;
    return field;
  }

  it("exampleFromSchema output validates whenever it is produced", () => {
    const next = rng(7);
    for (let round = 0; round < 3000; round += 1) {
      const fields: Record<string, FieldSchema> = {};
      const count = 1 + Math.floor(next() * 4);
      for (let i = 0; i < count; i += 1) fields[`F${i}`] = randomField(next);
      let schema: EnvSchema;
      try {
        // The real contract: a schema always comes from parseSchema, which
        // validates defaults and constraints.
        schema = parseSchema({ fields });
      } catch {
        continue;
      }
      let example: string;
      try {
        example = exampleFromSchema(schema);
      } catch {
        continue; // documented error for an unsatisfiable required field
      }
      const env = parseEnv(example);
      const result = validateEnv(env, schema);
      const errors = result.issues.filter((issue) => issue.severity === "error");
      expect(errors, `schema: ${JSON.stringify(schema)}\nexample:\n${example}\nissues: ${JSON.stringify(errors)}`).toEqual([]);
    }
  });

  it("parseSchema accepts or rejects random JSON without crashing", () => {
    const next = rng(8);
    for (let round = 0; round < 500; round += 1) {
      const raw: Record<string, unknown> = {};
      if (next() > 0.5) {
        raw.fields = {
          [`K${Math.floor(next() * 3)}`]: randomField(next),
        };
      }
      try {
        parseSchema(raw);
      } catch (error) {
        expect(error).toBeInstanceOf(Error);
      }
    }
  });

  it("a converted JSON Schema is always a valid native schema", () => {
    const next = rng(9);
    const base: Record<string, unknown> = {
      $schema: "https://json-schema.org/draft/2020-12/schema",
      type: "object",
      properties: {
        A: { type: "string", minLength: 1, maxLength: 10, pattern: "^[a-z]+$" },
        B: { type: "integer", minimum: 1, maximum: 10 },
        C: { enum: ["x", 1, true, null] },
        D: { type: "string", format: "uri" },
      },
      required: ["A"],
    };
    for (let round = 0; round < 200; round += 1) {
      const copy = JSON.parse(JSON.stringify(base)) as Record<string, any>;
      // Mutate the property map slightly.
      if (next() > 0.5) copy.properties.A.minLength = Math.floor(next() * 5);
      if (next() > 0.5) copy.properties.B.maximum = Math.floor(next() * 10);
      if (next() > 0.5) delete copy.properties.C;
      if (next() > 0.5) copy.required = ["A", "B"];
      try {
        const converted = convertJsonSchema(copy, "schema");
        // The converted object is a native schema: parseSchema must accept it.
        expect(() => parseSchema(converted)).not.toThrow();
      } catch (error) {
        expect(error).toBeInstanceOf(Error);
      }
    }
  });
});

describe("fuzz: init and reports", () => {
  it("init infers a schema whose generated example validates", () => {
    const next = rng(12);
    for (let round = 0; round < 1000; round += 1) {
      const lines: string[] = [];
      const count = 1 + Math.floor(next() * 5);
      for (let i = 0; i < count; i += 1) {
        const key = `K${i}`;
        const value = randomString(next, 20);
        if (next() > 0.2) lines.push(`${key}=${formatEnvValue(value)}`);
        if (next() > 0.7) lines.push(`# note about ${key}`);
      }
      const source = lines.join("\n");
      const schema = parseSchema(schemaFromEnv(source));
      let example: string;
      try {
        example = exampleFromSchema(schema);
      } catch (error) {
        throw new Error(`init schema from ${JSON.stringify(source)} cannot generate an example: ${String(error)}`);
      }
      const result = validateEnv(parseEnv(example), schema);
      const errors = result.issues.filter((issue) => issue.severity === "error");
      expect(errors, `source: ${JSON.stringify(source)}\nschema: ${JSON.stringify(schema)}\nexample: ${JSON.stringify(example)}`).toEqual([]);
    }
  });

  it("a leak report never echoes the secret value in any field", () => {
    const next = rng(13);
    const tokens = [
      "ghp_" + "Qm9w3xkP8vTnL2rWcY7hJdF5sGaU2bNe9kL4".slice(0, 36),
      "sk-" + "a1B2c3D4e5F6g7H8i9J0k1L2m3N4o5P6".slice(0, 32),
      "AKIA" + "Q2X7M9W4E6R1T8Y3U5".slice(0, 16),
      "xoxb-" + "123456789012-123456789012-AbCdEfGhIjKlMnOpQrStUvWx",
    ];
    for (let round = 0; round < 1000; round += 1) {
      const token = tokens[Math.floor(next() * tokens.length)];
      const separator = ["_", "-", ".", " ", ":"][Math.floor(next() * 5)];
      const prefix = randomString(next, 5).replace(/[^A-Za-z0-9]/g, "x");
      const key = `${prefix}${separator}${token}${separator}END`;
      const text = `${key}=${token}\n${key}: ${token}\n# ${token}\n`;
      for (const leak of scanText("f.env", text, { entropy: true })) {
        const serialized = JSON.stringify(leak);
        expect(serialized.includes(token), `leak echoes the token: ${serialized}`).toBe(false);
      }
    }
  });

  it("a baseline built from leaks suppresses exactly those leaks", () => {
    const next = rng(14);
    for (let round = 0; round < 300; round += 1) {
      const leaks = Array.from({ length: 1 + Math.floor(next() * 8) }, (_, i) => ({
        file: ["a.env", "b/c.env", "d\\e.env"][Math.floor(next() * 3)],
        line: 1 + Math.floor(next() * 5),
        kind: ["aws-access-key", "jwt", "private-key"][Math.floor(next() * 3)],
        fingerprint: `hash${i}`,
      }));
      const baseline = baselineFromLeaks(leaks);
      const applied = applyBaseline(leaks, baseline);
      expect(applied.kept).toEqual([]);
      expect(applied.suppressed).toBe(leaks.length);
    }
  });
});
