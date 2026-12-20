import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { applyBaseline, baselineFromLeaks, loadBaseline } from "../src/baseline.js";
import { scanTextWithFingerprints } from "../src/scan.js";
import { run } from "../src/cli.js";

const SECRET = ["sk-", "abcdefghijklmnopqrstuvwxyz123456"].join("");
const OTHER_SECRET = ["sk-", "zyxwvutsrqponmlkjihgfedcba654321"].join("");

function temp(): string {
  return mkdtempSync(join(tmpdir(), "envsentinel-baseline-"));
}

function capture(fn: () => number): { code: number; out: string[]; err: string[] } {
  const out: string[] = [];
  const err: string[] = [];
  const log = console.log;
  const error = console.error;
  console.log = (message?: unknown) => out.push(String(message ?? ""));
  console.error = (message?: unknown) => err.push(String(message ?? ""));
  try {
    return { code: fn(), out, err };
  } finally {
    console.log = log;
    console.error = error;
  }
}

describe("baselineFromLeaks", () => {
  it("stores file, kind, key, and a line hash - never the value", () => {
    const leaks = scanTextWithFingerprints("a.env", `TOKEN=${SECRET}\n`);
    const baseline = baselineFromLeaks(leaks);
    expect(baseline.version).toBe(1);
    expect(baseline.leaks).toHaveLength(1);
    expect(baseline.leaks[0]).toMatchObject({ file: "a.env", kind: "openai-key", key: "TOKEN" });
    expect(baseline.leaks[0].hash).toMatch(/^[a-f0-9]{64}$/);
    expect(JSON.stringify(baseline)).not.toContain(SECRET);
  });

  it("de-duplicates identical findings and sorts entries", () => {
    const leaks = [
      ...scanTextWithFingerprints("b.env", `A=${SECRET}\nA=${SECRET}\n`),
      ...scanTextWithFingerprints("a.env", `B=${SECRET}\n`),
    ];
    const baseline = baselineFromLeaks(leaks);
    expect(baseline.leaks.map((entry) => entry.file)).toEqual(["a.env", "b.env"]);
    expect(baseline.leaks).toHaveLength(2);
  });

  it("keeps an entry without a key", () => {
    const baseline = baselineFromLeaks(scanTextWithFingerprints("config.json", `"${SECRET}"`));
    expect(baseline.leaks[0].key).toBeUndefined();
  });
});

describe("applyBaseline", () => {
  const leaks = scanTextWithFingerprints("a.env", `A=${SECRET}\nB=${SECRET}\n`);

  it("suppresses only matching file, kind, and fingerprint", () => {
    const baseline = baselineFromLeaks([leaks[0]]);
    const result = applyBaseline(leaks, baseline);
    expect(result.suppressed).toBe(1);
    expect(result.kept.map((leak) => leak.line)).toEqual([2]);
  });

  it("does not suppress a changed secret on the same line", () => {
    const before = scanTextWithFingerprints("a.env", `A=${SECRET}\n`);
    const after = scanTextWithFingerprints("a.env", `A=${OTHER_SECRET}\n`);
    expect(applyBaseline(after, baselineFromLeaks(before))).toMatchObject({ suppressed: 0 });
  });

  it("still suppresses after the line moves", () => {
    const before = scanTextWithFingerprints("a.env", `A=${SECRET}\n`);
    const after = scanTextWithFingerprints("a.env", `# header\nB=1\nA=${SECRET}\n`);
    const result = applyBaseline(after, baselineFromLeaks(before));
    expect(result.suppressed).toBe(1);
    expect(result.kept).toEqual([]);
  });

  it("does not suppress a finding from another file", () => {
    const baseline = baselineFromLeaks(scanTextWithFingerprints("other.env", `A=${SECRET}\n`));
    expect(applyBaseline(leaks, baseline).suppressed).toBe(0);
  });

  it("matches entries written with Windows path separators", () => {
    const nested = scanTextWithFingerprints("src/app.env", `A=${SECRET}\n`);
    const baseline = baselineFromLeaks(
      nested.map((leak) => ({ ...leak, file: leak.file.replace(/\//g, "\\") })),
    );
    expect(applyBaseline(nested, baseline).suppressed).toBe(nested.length);
  });

  it("keeps findings without a fingerprint", () => {
    const plain = [{ file: "a.env", line: 1, kind: "openai-key" }];
    expect(applyBaseline(plain, baselineFromLeaks(leaks)).kept).toEqual(plain);
  });

  it("does not suppress a new or rotated PEM private key", () => {
    const header = ["-----BEGIN", "RSA PRIVATE KEY-----"].join(" ");
    const end = ["-----END", "RSA PRIVATE KEY-----"].join(" ");
    const before = scanTextWithFingerprints("keys.pem", `${header}\nOLDBODY\n${end}\n`);
    // A second key appended to the same file: its header line is identical.
    const appended = scanTextWithFingerprints(
      "keys.pem",
      `${header}\nOLDBODY\n${end}\n${header}\nNEWBODY\n${end}\n`,
    );
    const result = applyBaseline(appended, baselineFromLeaks(before));
    expect(result.suppressed).toBe(1);
    expect(result.kept.map((leak) => leak.line)).toEqual([4]);

    // The body changed in place: the same header must not hide it either.
    const rotated = scanTextWithFingerprints("keys.pem", `${header}\nNEWBODY\n${end}\n`);
    expect(applyBaseline(rotated, baselineFromLeaks(before)).suppressed).toBe(0);
  });

  it("does not tie a one-line PEM key to a later key", () => {
    const header = ["-----BEGIN", "RSA PRIVATE KEY-----"].join(" ");
    const end = ["-----END", "RSA PRIVATE KEY-----"].join(" ");
    const oneLine = (tag: string): string => `${header}${tag}${end}`;
    const before = scanTextWithFingerprints(
      "keys.env",
      `A=${oneLine("OLDA")}\nB=${oneLine("OLDB")}\n`,
    );
    // Only B changed: A is the same line and must stay suppressed.
    const after = scanTextWithFingerprints(
      "keys.env",
      `A=${oneLine("OLDA")}\nB=${oneLine("NEWB")}\n`,
    );
    const result = applyBaseline(after, baselineFromLeaks(before));
    expect(result.suppressed).toBe(1);
    expect(result.kept.map((leak) => leak.line)).toEqual([2]);
    // A rotated one-line key is still a new finding.
    const rotated = scanTextWithFingerprints("keys.env", `A=${oneLine("NEWA")}\nB=${oneLine("OLDB")}\n`);
    expect(applyBaseline(rotated, baselineFromLeaks(before)).kept.map((leak) => leak.line)).toEqual([1]);
  });

  it("does not suppress a rotated PEM key longer than 512 lines", () => {
    const header = ["-----BEGIN", "RSA PRIVATE KEY-----"].join(" ");
    const end = ["-----END", "RSA PRIVATE KEY-----"].join(" ");
    const block = (tag: string): string =>
      `${header}\n${Array.from({ length: 520 }, (_, i) => `${tag}${i}`.padEnd(64, "A")).join("\n")}\n${end}\n`;
    const before = scanTextWithFingerprints("keys.pem", block("OLD"));
    const after = scanTextWithFingerprints("keys.pem", block("NEW"));
    expect(applyBaseline(after, baselineFromLeaks(before)).suppressed).toBe(0);
    // The same long key is still suppressed after it moves.
    const moved = scanTextWithFingerprints("keys.pem", `# header\n${block("OLD")}`);
    expect(applyBaseline(moved, baselineFromLeaks(before)).suppressed).toBe(1);
  });

  it("still suppresses the same PEM key after it moves", () => {
    const header = ["-----BEGIN", "RSA PRIVATE KEY-----"].join(" ");
    const end = ["-----END", "RSA PRIVATE KEY-----"].join(" ");
    const before = scanTextWithFingerprints("keys.pem", `${header}\nBODY\n${end}\n`);
    const after = scanTextWithFingerprints("keys.pem", `# header\n${header}\nBODY\n${end}\n`);
    expect(applyBaseline(after, baselineFromLeaks(before)).suppressed).toBe(1);
  });

  it("bounds PEM block hashing on a crafted file", () => {
    const header = ["-----BEGIN", "RSA PRIVATE KEY-----"].join(" ");
    const end = ["-----END", "RSA PRIVATE KEY-----"].join(" ");
    const body = "A".repeat(1024);
    const filler = Array.from({ length: 5000 }, () => body);
    // Two headers share one END: the first block spans ~10 MB and is over the
    // hash budget, so its header falls back to the line fingerprint instead of
    // hashing the same long suffix again (quadratic work on untrusted input).
    const source = [header, ...filler, header, ...filler, end].join("\n");
    const leaks = scanTextWithFingerprints("keys.pem", source);
    expect(leaks).toHaveLength(2);
    const lineHash = createHash("sha256").update(header).digest("hex");
    expect(leaks[0].fingerprint).toBe(lineHash);
    // The second block (~5 MB) still fits: it keeps its whole-block hash.
    expect(leaks[1].fingerprint).not.toBe(lineHash);
  });
});

describe("loadBaseline", () => {
  function written(content: unknown): string {
    const dir = temp();
    const path = join(dir, "baseline.json");
    writeFileSync(path, typeof content === "string" ? content : JSON.stringify(content));
    return path;
  }

  it("round-trips a generated baseline, BOM included", () => {
    const baseline = baselineFromLeaks(scanTextWithFingerprints("a.env", `A=${SECRET}\n`));
    expect(loadBaseline(written(baseline))).toEqual(baseline);
    expect(loadBaseline(written(`\uFEFF${JSON.stringify(baseline)}`))).toEqual(baseline);
  });

  it("reports a missing file with the label", () => {
    expect(() => loadBaseline(join(temp(), "nope.json"), "base.json")).toThrow(/base\.json: cannot read/);
  });

  it("reports invalid JSON without echoing content", () => {
    const path = written(`{"version":1,"leaks":[{"file":"a.env","hash":"${SECRET}`);
    let message = "";
    try {
      loadBaseline(path);
    } catch (error) {
      message = (error as Error).message;
    }
    expect(message).toMatch(/invalid JSON/);
    expect(message).not.toContain(SECRET);
  });

  const invalid: Array<[string, unknown, RegExp]> = [
    ["non-object", [], /expected a JSON object/],
    ["wrong version", { version: 2, leaks: [] }, /unsupported baseline version/],
    ["missing version", { leaks: [] }, /unsupported baseline version/],
    ["non-array leaks", { version: 1, leaks: {} }, /"leaks" must be an array/],
    ["non-object entry", { version: 1, leaks: ["x"] }, /leaks\[0\] must be an object/],
    [
      "unknown entry property",
      { version: 1, leaks: [{ file: "a", kind: "k", hash: "h", value: "x" }] },
      /unknown property "value"/,
    ],
    ["empty file", { version: 1, leaks: [{ file: "", kind: "k", hash: "h" }] }, /"file" must be a non-empty string/],
    ["missing kind", { version: 1, leaks: [{ file: "a", hash: "h" }] }, /"kind" must be a non-empty string/],
    ["non-string hash", { version: 1, leaks: [{ file: "a", kind: "k", hash: 5 }] }, /"hash" must be a non-empty string/],
    ["non-string key", { version: 1, leaks: [{ file: "a", kind: "k", hash: "h", key: 1 }] }, /"key" must be a string/],
  ];

  it.each(invalid)("rejects %s", (_label, content, message) => {
    expect(() => loadBaseline(written(content))).toThrow(message);
  });
});

describe("cli scan baseline", () => {
  function project(): string {
    const dir = temp();
    writeFileSync(join(dir, "leak.env"), `TOKEN=${SECRET}\n`);
    return dir;
  }

  it("writes a baseline, then fails only on new findings", () => {
    const dir = project();
    const written = capture(() => run(["scan", "--write-baseline", "base.json"], dir));
    expect(written.code).toBe(0);
    expect(written.out.join("\n")).toContain("wrote base.json (1 finding(s))");
    const baseline = JSON.parse(readFileSync(join(dir, "base.json"), "utf8"));
    expect(baseline.leaks).toHaveLength(1);
    expect(readFileSync(join(dir, "base.json"), "utf8")).not.toContain(SECRET);

    const clean = capture(() => run(["scan", "--baseline", "base.json"], dir));
    expect(clean.code).toBe(0);
    expect(clean.err.join("\n")).toContain("baselined  1 known finding(s)");
    expect(clean.out.join("\n")).toContain("ok  no new secrets found");

    const json = capture(() => run(["scan", "--baseline", "base.json", "--json"], dir));
    expect(json.code).toBe(0);
    const report = JSON.parse(json.out.join("\n"));
    expect(report).toMatchObject({ ok: true, baselined: 1, leaks: [] });

    const sarif = capture(() => run(["scan", "--baseline", "base.json", "--sarif"], dir));
    expect(sarif.code).toBe(0);
    expect(JSON.parse(sarif.out.join("\n")).runs[0].results).toEqual([]);

    writeFileSync(join(dir, "leak.env"), `TOKEN=${OTHER_SECRET}\n`);
    const changed = capture(() => run(["scan", "--baseline", "base.json"], dir));
    expect(changed.code).toBe(1);
    expect(changed.err.join("\n")).toContain("secret  leak.env:1  openai-key");
  });

  it("prints the baseline to stdout with -", () => {
    const dir = project();
    const result = capture(() => run(["scan", "--write-baseline", "-"], dir));
    expect(result.code).toBe(0);
    expect(JSON.parse(result.out.join("\n")).version).toBe(1);
  });

  it("rejects conflicting flags", () => {
    const dir = project();
    const both = capture(() => run(["scan", "--baseline", "a.json", "--write-baseline", "b.json"], dir));
    expect(both.code).toBe(1);
    expect(both.err.join("\n")).toContain("choose one of --baseline or --write-baseline");

    const withJson = capture(() => run(["scan", "--write-baseline", "a.json", "--json"], dir));
    expect(withJson.code).toBe(1);
    expect(withJson.err.join("\n")).toContain("--write-baseline cannot be combined with --json");

    const withSarif = capture(() => run(["scan", "--write-baseline", "a.json", "--sarif"], dir));
    expect(withSarif.code).toBe(1);
  });

  it("reports a missing or broken baseline file", () => {
    const dir = project();
    const missing = capture(() => run(["scan", "--baseline", "nope.json"], dir));
    expect(missing.code).toBe(1);
    expect(missing.err.join("\n")).toContain("baseline not found: nope.json");

    writeFileSync(join(dir, "broken.json"), "{nope");
    const broken = capture(() => run(["scan", "--baseline", "broken.json"], dir));
    expect(broken.code).toBe(1);
    expect(broken.err.join("\n")).toContain("broken.json: invalid JSON");
  });

  it("keeps the fingerprint out of the scan --json report", () => {
    const dir = project();
    const result = capture(() => run(["scan", "--json"], dir));
    expect(result.code).toBe(1);
    const report = JSON.parse(result.out.join("\n"));
    expect(report.leaks).toEqual([{ file: "leak.env", line: 1, kind: "openai-key", key: "TOKEN" }]);
    expect(report.baselined).toBeUndefined();
  });
});
