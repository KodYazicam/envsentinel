import { describe, expect, it } from "vitest";
import { formatEnvValue, parseEnv, stringifyEnv } from "../src/parse.js";
import { exampleFromSchema, parseSchema, validateEnv } from "../src/schema.js";
import { schemaFromEnv } from "../src/init.js";
import { applyBaseline, baselineFromLeaks } from "../src/baseline.js";
import { sarifFromLeaks } from "../src/sarif.js";
import { scanTextWithFingerprints } from "../src/scan.js";

/**
 * Small invariant suite: instead of one hand-written case per edge, generate
 * many inputs from a fixed seed (so a failure is reproducible) and assert the
 * properties the whole tool relies on. No literal secret is written here -
 * values are assembled at runtime, and this file is scanned by `scan .` too.
 */

/** Deterministic LCG: the same seed always produces the same sequence. */
function rng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state * 1664525 + 1013904223) >>> 0;
    return state / 0x100000000;
  };
}

const NASTY = ["a", "Z", "0", " ", "\t", "\n", "\r", "#", '"', "'", "\\", "=", "$", "é", "😀", "\u0000", "\f", "\v"];

describe("invariants", () => {
  it("formatEnvValue round-trips every generated value through parseEnv", () => {
    const next = rng(42);
    for (let i = 0; i < 1_000; i += 1) {
      let value = "";
      const length = Math.floor(next() * 10);
      for (let j = 0; j < length; j += 1) value += NASTY[Math.floor(next() * NASTY.length)];
      expect(parseEnv(`K=${formatEnvValue(value)}`)).toEqual({ K: value });
    }
  });

  it("stringifyEnv round-trips odd key names without touching the prototype", () => {
    const map = parseEnv("__proto__=1\nconstructor=2\ntoString=a b\nA=x#y\n");
    expect(parseEnv(stringifyEnv(map))).toEqual(map);
  });

  it("a generated example validates for every field shape", () => {
    for (const type of ["string", "number", "boolean", "url", "email", "enum", "json"] as const) {
      for (const required of [undefined, true, false]) {
        for (const secret of [undefined, true]) {
          const field: Record<string, unknown> = {
            type,
            ...(required === undefined ? {} : { required }),
            ...(secret ? { secret: true } : {}),
          };
          if (type === "enum") field.values = ["", "a"];
          const schema = parseSchema({ fields: { K: field } });
          expect(validateEnv(parseEnv(exampleFromSchema(schema)), schema).ok).toBe(true);
        }
      }
    }
  });

  it("schemaFromEnv never copies a value into the schema", () => {
    // "on" infers a boolean, "42" a number: the schema may contain the words
    // "boolean" / "number" and "required": true, but never these values.
    const values = ["supersecret123", "postgres://user:pw@host/db", "on", "42"];
    const source = values.map((value, index) => `KEY_${index}=${value}`).join("\n");
    const schema = JSON.stringify(schemaFromEnv(source));
    for (const value of values) expect(schema).not.toContain(value);
  });

  it("a baseline built from the current leaks suppresses exactly them", () => {
    const first = "sk-" + "abcdefghijklmnopqrstuvwxyz123456";
    const second = "sk-" + "zyxwvutsrqponmlkjihgfedcba654321";
    const leaks = scanTextWithFingerprints("app.env", `A=${first}\nB=${second}\n`);
    expect(leaks).toHaveLength(2);

    const baseline = baselineFromLeaks(leaks);
    expect(applyBaseline(leaks, baseline)).toEqual({ kept: [], suppressed: 2 });
    // A changed value is a new leak: the fingerprint of the line changed.
    const changed = scanTextWithFingerprints("app.env", `A=${first}\nB=${first}\n`);
    expect(applyBaseline(changed, baseline).kept).toHaveLength(1);
  });

  it("no report ever carries a secret value", () => {
    const secret = "sk-" + "abcdefghijklmnopqrstuvwxyz123456";
    const leaks = scanTextWithFingerprints("app.env", `TOKEN=${secret}\n`);
    expect(leaks).toHaveLength(1);
    for (const report of [leaks, sarifFromLeaks(leaks), baselineFromLeaks(leaks)]) {
      expect(JSON.stringify(report)).not.toContain(secret);
    }
  });
});
