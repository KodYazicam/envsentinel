import { describe, expect, it } from "vitest";
import { expandEnv } from "../src/expand.js";
import { expandEnv as expandFromIndex } from "../src/index.js";

describe("expandEnv", () => {
  it("leaves plain values untouched", () => {
    const values = { A: "plain", B: "two words", C: "", D: "100%" };
    expect(expandEnv(values)).toEqual({ env: values, issues: [] });
  });

  it("handles an empty input", () => {
    expect(expandEnv({})).toEqual({ env: {}, issues: [] });
  });

  it("resolves $NAME and ${NAME}", () => {
    const { env, issues } = expandEnv({ A: "one", B: "$A", C: "${A}", D: "x-$A-${A}-y" });
    expect(env).toEqual({ A: "one", B: "one", C: "one", D: "x-one-one-y" });
    expect(issues).toEqual([]);
  });

  it("resolves forward references and chains", () => {
    const { env } = expandEnv({ C: "${B}", B: "${A}-two", A: "one" });
    expect(env).toEqual({ C: "one-two", B: "one-two", A: "one" });
  });

  it("takes the longest name for $NAME", () => {
    // $A_suffix is one name, not $A followed by "_suffix".
    const { env, issues } = expandEnv({ A: "x", A_suffix: "y", V: "$A_suffix" });
    expect(env.V).toBe("y");
    expect(issues).toEqual([]);
  });

  it("supports :- (unset or empty) and - (unset only) defaults", () => {
    const { env, issues } = expandEnv({
      EMPTY: "",
      A: "${MISSING:-fallback}",
      B: "${EMPTY:-fallback}",
      C: "${EMPTY-fallback}",
      D: "${MISSING-fallback}",
      E: "${MISSING:-}",
    });
    expect(env).toEqual({ EMPTY: "", A: "fallback", B: "fallback", C: "", D: "fallback", E: "" });
    expect(issues).toEqual([]);
  });

  it("expands nested defaults", () => {
    const { env } = expandEnv({ B: "bee", A: "${MISSING:-${B}}", C: "${MISSING:-$B}" });
    expect(env).toEqual({ B: "bee", A: "bee", C: "bee" });
  });

  it("keeps a backslash-escaped dollar literal", () => {
    const { env, issues } = expandEnv({ A: "\\$B", B: "x", C: "a\\$B" });
    expect(env).toEqual({ A: "$B", B: "x", C: "a$B" });
    expect(issues).toEqual([]);
  });

  it("keeps a dollar that starts no reference", () => {
    const values = { A: "$", B: "$1", C: "$ {A}", D: "cost: $", E: "$-x" };
    expect(expandEnv(values)).toEqual({ env: values, issues: [] });
  });

  it("keeps an unterminated reference literal", () => {
    const values = { A: "${B", B: "x", C: "${B:-${A}" };
    expect(expandEnv(values)).toEqual({ env: values, issues: [] });
  });

  it("keeps a reference with an invalid name literal", () => {
    const values = { A: "${}", B: "${1A}", C: "${A B}", D: "${A:?msg}" };
    expect(expandEnv(values)).toEqual({ env: values, issues: [] });
  });

  it("lets an escaped brace stay inside a default word", () => {
    expect(expandEnv({ A: "${MISSING:-a\\}b}" }).env.A).toBe("a\\}b");
  });

  it("does not count an escaped dollar as opening a nested reference", () => {
    // \${ is the literal text "$" + "{", so the final } closes the outer
    // reference: the default word is "${B", like in a shell.
    expect(expandEnv({ A: "${A:-\\${B}" }).env.A).toBe("${B");
    // The same when the escaped brace happens to be balanced: the inner }
    // is literal, the outer one closes the reference.
    expect(expandEnv({ A: "${A:-\\${B}}" }).env.A).toBe("${B}");
  });

  it("pairs backslashes before deciding what a dollar escapes", () => {
    // `\\` is one literal backslash, so the following ${B} is still a reference.
    expect(expandEnv({ K: "${M:-\\\\${B}}", B: "bee" }).env.K).toBe("\\bee");
    // A single backslash still keeps the dollar literal.
    expect(expandEnv({ K: "${M:-\\${B}}", B: "bee" }).env.K).toBe("${B}");
  });

  it("warns on an undefined reference and expands it to empty", () => {
    const { env, issues } = expandEnv({ A: "before-${MISSING}-after" });
    expect(env.A).toBe("before--after");
    expect(issues).toEqual([
      { key: "A", message: "undefined variable (MISSING)", severity: "warning" },
    ]);
  });

  it("warns once per key and reason", () => {
    const { issues } = expandEnv({ A: "${X}-${X}-$X" });
    expect(issues).toHaveLength(1);
  });

  it("prefers file values over the fallback and uses it for the rest", () => {
    const fallback = { A: "process", P: "9000" };
    const { env, issues } = expandEnv({ A: "file", B: "${A}", PORT: "${P}" }, { fallback });
    expect(env).toEqual({ A: "file", B: "file", PORT: "9000" });
    expect(issues).toEqual([]);
  });

  it("resolves a self reference from the fallback or the default, not its own value", () => {
    expect(expandEnv({ PORT: "${PORT:-3000}" }).env.PORT).toBe("3000");
    expect(expandEnv({ PORT: "${PORT:-3000}" }, { fallback: { PORT: "8080" } }).env.PORT).toBe("8080");
    // No fallback and no default: the reference is undefined, not a cycle.
    const { env, issues } = expandEnv({ PORT: "${PORT}" });
    expect(env.PORT).toBe("");
    expect(issues).toEqual([
      { key: "PORT", message: "undefined variable (PORT)", severity: "warning" },
    ]);
  });

  it("warns on a cycle and expands it to empty", () => {
    const { env, issues } = expandEnv({ A: "${B}", B: "${A}" });
    expect(env).toEqual({ A: "", B: "" });
    expect(issues).toEqual([
      { key: "B", message: "circular reference (A)", severity: "warning" },
    ]);
  });

  it("falls back to the default inside a cycle", () => {
    const { env, issues } = expandEnv({ A: "${B:-x}", B: "${A:-y}" });
    expect(env).toEqual({ A: "y", B: "y" });
    expect(issues).toEqual([
      { key: "B", message: "circular reference (A)", severity: "warning" },
    ]);
  });

  it("expands a cycle the same way whatever the key order", () => {
    const forward = expandEnv({ A: "x$B", B: "${A}" });
    const reverse = expandEnv({ B: "${A}", A: "x$B" });
    expect(forward.env).toEqual(reverse.env);
    expect(forward.issues).toEqual(reverse.issues);

    const defaults = expandEnv({ A: "${B:-x}", B: "${A:-y}" });
    const reversedDefaults = expandEnv({ B: "${A:-y}", A: "${B:-x}" });
    expect(defaults.env).toEqual(reversedDefaults.env);
    expect(defaults.issues).toEqual(reversedDefaults.issues);
  });

  it("stops at the depth limit with a warning", () => {
    const { env, issues } = expandEnv({ A: "${B}", B: "${C}", C: "end" }, { maxDepth: 0 });
    expect(env).toEqual({ A: "", B: "", C: "end" });
    // Every key whose reference was cut is named; C has no reference.
    expect(issues).toEqual([
      { key: "A", message: "expansion nested deeper than 0 levels", severity: "warning" },
      { key: "B", message: "expansion nested deeper than 0 levels", severity: "warning" },
    ]);
  });

  it("never erases a literal value reached through a too-deep reference", () => {
    const { env } = expandEnv({ A: "${B}", B: "literal" }, { maxDepth: 0 });
    expect(env).toEqual({ A: "", B: "literal" });
  });

  it("resolves a long chain in linear reads", () => {
    // A chain longer than the depth budget used to be retried pass by pass:
    // every pass re-resolved every pending key, O(n^2) property reads.
    const n = 1000;
    const values: Record<string, string> = {};
    const name = (i: number) => `K${String(i).padStart(6, "0")}`;
    for (let i = 0; i < n; i += 1) values[name(i)] = `\${${name(i + 1)}}`;
    values[name(n)] = "end";
    let reads = 0;
    const counted = new Proxy(values, {
      getOwnPropertyDescriptor(target, key) {
        reads += 1;
        return Reflect.getOwnPropertyDescriptor(target, key);
      },
      get(target, key, receiver) {
        reads += 1;
        return Reflect.get(target, key, receiver);
      },
    });
    const { env, issues } = expandEnv(counted);
    expect(env[name(0)]).toBe("end");
    expect(issues).toEqual([]);
    // Linear is ~70 reads per key; the quadratic loop was ~1600.
    expect(reads).toBeLessThan(n * 200);
  });

  it("stays linear for a large multi-line value", () => {
    // A multi-line value reaches expand as a cons string joined from a first
    // fragment plus split lines (the shape parseEnv produces). Appending the
    // output one character at a time used to flatten it over and over: 30k
    // lines took tens of seconds, the 5s test timeout is the bound, like the
    // parser's unterminated-quote test.
    const lines = Array.from({ length: 30_000 }, (_, i) => `line ${i} ${"x".repeat(40)}`);
    const value = ["A", ...lines].join("\n");
    const { env } = expandEnv({ A: value });
    expect(env.A).toBe(value);
  });

  it("resolves a chain the same way whatever the key order", () => {
    const forward: Record<string, string> = {};
    const reverse: Record<string, string> = {};
    for (let i = 0; i < 11; i += 1) {
      forward[`K${i}`] = `\${K${i + 1}}`;
      reverse[`K${i}`] = `\${K${i + 1}}`;
    }
    forward.K11 = "end";
    reverse.K11 = "end";
    const ordered = Object.fromEntries(Object.entries(reverse).reverse());
    const a = expandEnv(forward);
    const b = expandEnv(ordered);
    expect(a.env).toEqual(b.env);
    expect(a.issues).toEqual(b.issues);
    // Each key resolves from its own root, so the chain is complete.
    expect(a.env.K11).toBe("end");
    expect(a.env.K0).toBe("end");
  });

  it("counts a default word as an expansion level", () => {
    // One level of nesting is available: the reference itself.
    expect(expandEnv({ A: "${MISSING:-x}" }, { maxDepth: 1 }).env.A).toBe("x");
    // At the limit the default word is cut like a too-deep reference.
    const cut = expandEnv({ A: "${MISSING:-x}" }, { maxDepth: 0 });
    expect(cut.env.A).toBe("");
    expect(cut.issues).toEqual([
      { key: "A", message: "expansion nested deeper than 0 levels", severity: "warning" },
    ]);
  });

  it("stops a deeply nested default at the depth limit instead of the call stack", () => {
    // A pathological `${A:-${A:-...x...}}` used to overflow the stack.
    const depth = 20_000;
    const value = "${A:-".repeat(depth) + "x" + "}".repeat(depth);
    const { env, issues } = expandEnv({ K: value });
    expect(env.K).toBe("");
    expect(issues).toEqual([
      { key: "K", message: "expansion nested deeper than 10 levels", severity: "warning" },
    ]);
  });

  it("ignores an invalid maxDepth instead of looping or cutting everything", () => {
    expect(expandEnv({ A: "${B}", B: "x" }, { maxDepth: -1 }).env.A).toBe("x");
    expect(expandEnv({ A: "${B}", B: "x" }, { maxDepth: 1.5 }).env.A).toBe("x");
  });

  it("keeps reserved names as ordinary keys", () => {
    const values = Object.fromEntries([
      ["__proto__", "${A}"],
      ["constructor", "c"],
      ["A", "x"],
    ]);
    const { env } = expandEnv(values);
    expect(Object.hasOwn(env, "__proto__")).toBe(true);
    expect(env["__proto__"]).toBe("x");
    expect(env.constructor).toBe("c");
    expect(({} as Record<string, unknown>).__proto__).not.toBe("x");
  });

  it("never puts a value in an issue", () => {
    const secret = "sk-" + "abcdefghijklmnopqrstuvwxyz123456";
    const { env, issues } = expandEnv({ TOKEN: secret, COPY: "${MISSING}", BOTH: "${TOKEN}" });
    expect(env.COPY).toBe("");
    expect(env.BOTH).toBe(secret);
    expect(JSON.stringify(issues)).not.toContain(secret);
    expect(JSON.stringify(issues)).not.toContain("abcdefghijklmnopqrstuvwxyz");
  });

  it("is exported from the library entry point", () => {
    expect(expandFromIndex).toBe(expandEnv);
  });
});
