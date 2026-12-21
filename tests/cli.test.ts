import { existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { run } from "../src/cli.js";
import { parseEnv } from "../src/parse.js";
import { FAKE_OPENAI_KEY } from "./fixtures.js";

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

function project(schema: unknown): string {
  const dir = mkdtempSync(join(tmpdir(), "envsentinel-cli-"));
  writeFileSync(join(dir, "env.schema.json"), JSON.stringify(schema));
  return dir;
}

describe("check --fix", () => {
  it("creates a missing env file from defaults and then validates", () => {
    const dir = project({
      fields: {
        PORT: { type: "number", default: "3000" },
        DEBUG: { type: "boolean", default: "false" },
      },
    });

    const first = capture(() => run(["check", "--fix"], dir));
    expect(first.code).toBe(0);
    expect(first.out.join("\n")).toContain("fixed  PORT, DEBUG");
    expect(readFileSync(join(dir, ".env"), "utf8")).toBe("PORT=3000\nDEBUG=false\n");

    const second = capture(() => run(["check", "--fix"], dir));
    expect(second.code).toBe(0);
    expect(second.out.join("\n")).not.toContain("fixed");
    expect(readFileSync(join(dir, ".env"), "utf8")).toBe("PORT=3000\nDEBUG=false\n");
  });

  it("preserves existing content and never duplicates a key", () => {
    const dir = project({
      fields: {
        PORT: { type: "number", default: "3000" },
        DEBUG: { type: "boolean", default: "false" },
      },
    });
    writeFileSync(join(dir, ".env"), "EXISTING=1\nPORT=4000");

    expect(capture(() => run(["check", "--fix"], dir)).code).toBe(0);
    expect(readFileSync(join(dir, ".env"), "utf8")).toBe("EXISTING=1\nPORT=4000\nDEBUG=false\n");
  });

  it("leaves an existing empty value alone", () => {
    const dir = project({ fields: { PORT: { type: "number", default: "3000" } } });
    writeFileSync(join(dir, ".env"), "PORT=\n");

    expect(capture(() => run(["check", "--fix"], dir)).code).toBe(0);
    expect(readFileSync(join(dir, ".env"), "utf8")).toBe("PORT=\n");
  });

  it("honours --env and creates that file", () => {
    const dir = project({ fields: { A: { type: "string", default: "1" } } });

    expect(capture(() => run(["check", "--fix", "--env", "custom.env"], dir)).code).toBe(0);
    expect(readFileSync(join(dir, "custom.env"), "utf8")).toBe("A=1\n");
  });

  it("escapes newline-bearing defaults instead of injecting an assignment", () => {
    const dir = project({ fields: { TOKEN: { type: "string", default: "a\nINJECTED=1" } } });

    expect(capture(() => run(["check", "--fix"], dir)).code).toBe(0);
    const content = readFileSync(join(dir, ".env"), "utf8");
    expect(content.trim().split("\n")).toHaveLength(1);
    expect(parseEnv(content)).toEqual({ TOKEN: "a\nINJECTED=1" });
  });

  it("reports fixed key names in --json without values", () => {
    const dir = project({ fields: { API_KEY: { type: "string", default: "super-secret", secret: true } } });

    const result = capture(() => run(["check", "--fix", "--json"], dir));
    expect(result.code).toBe(0);
    const report = JSON.parse(result.out.join("\n"));
    expect(report.fixed).toEqual(["API_KEY"]);
    expect(JSON.stringify(report)).not.toContain("super-secret");
  });

  it("does not create a file when there is nothing to fix", () => {
    const dir = project({ fields: { REQUIRED: { type: "string" } } });

    expect(capture(() => run(["check", "--fix"], dir)).code).toBe(1);
    expect(existsSync(join(dir, ".env"))).toBe(false);
  });

  it("prefixes write errors with the env file name", () => {
    const dir = project({ fields: { A: { type: "string", default: "1" } } });

    const result = capture(() => run(["check", "--fix", "--env", "missing/.env"], dir));
    expect(result.code).toBe(1);
    expect(result.err.join("\n")).toContain("missing/.env: cannot write env file");
    expect(result.err.join("\n")).not.toMatch(/^ENOENT/m);
  });

  it("never overwrites an env file it cannot read", () => {
    const dir = project({ fields: { A: { type: "string", default: "1" } } });
    mkdirSync(join(dir, ".env"));

    const result = capture(() => run(["check", "--fix"], dir));
    expect(result.code).toBe(1);
    expect(result.err.join("\n")).toContain(".env: cannot read env file");
  });

  it("does not append defaults inside an unterminated quoted value", () => {
    const dir = project({
      fields: {
        CONFIG: { type: "string", maxLength: 6 },
        A: { type: "string", default: "1" },
      },
    });
    writeFileSync(join(dir, ".env"), 'CONFIG="abc\n');

    const result = capture(() => run(["check", "--fix"], dir));
    expect(result.code).toBe(1);
    expect(result.err.join("\n")).toContain("unterminated quoted value");
    // The default must not become part of CONFIG's open value.
    expect(readFileSync(join(dir, ".env"), "utf8")).toBe('CONFIG="abc\n');
  });
});

describe("cli argument parsing", () => {
  it("uses the positional target after a flag for scan", () => {
    const root = mkdtempSync(join(tmpdir(), "envsentinel-cli-scan-"));
    writeFileSync(join(root, ".env"), `TOKEN=${FAKE_OPENAI_KEY}\n`);
    mkdirSync(join(root, "safe"));
    writeFileSync(join(root, "safe", "ok.env"), "PORT=1\n");

    const result = capture(() => run(["scan", "--json", "safe"], root));
    expect(result.code).toBe(0);
    const report = JSON.parse(result.out.join("\n"));
    expect(report.leaks).toEqual([]);
    expect(report.filesScanned).toBe(1);
  });

  it("reports a flag that is missing its value", () => {
    const dir = project({ fields: {} });

    const result = capture(() => run(["check", "--schema"], dir));
    expect(result.code).toBe(1);
    expect(result.err.join("\n")).toContain("missing value for --schema");
  });

  it("does not consume the next flag as a value", () => {
    const dir = project({ fields: {} });

    const result = capture(() => run(["check", "--schema", "--strict"], dir));
    expect(result.code).toBe(1);
    expect(result.err.join("\n")).toContain("missing value for --schema");
    expect(result.err.join("\n")).not.toContain("looked for --strict");
  });

  it("prints help for a subcommand", () => {
    const result = capture(() => run(["check", "--help"]));
    expect(result.code).toBe(0);
    expect(result.out.join("\n")).toContain("Usage:");
  });

  it("accepts the --flag=value form for value flags", () => {
    const dir = mkdtempSync(join(tmpdir(), "envsentinel-cli-equals-"));
    writeFileSync(
      join(dir, "custom.schema.json"),
      JSON.stringify({ fields: { A: { type: "string", required: false } } }),
    );

    expect(capture(() => run(["check", "--schema=custom.schema.json", "--env=.env"], dir)).code).toBe(0);

    const generated = capture(() => run(["example", "--schema=custom.schema.json", "--out=custom.example"], dir));
    expect(generated.code).toBe(0);
    expect(readFileSync(join(dir, "custom.example"), "utf8")).toContain("A=");

    const shortForm = capture(() => run(["types", "--schema=custom.schema.json", "-o=custom.d.ts"], dir));
    expect(shortForm.code).toBe(0);
    expect(readFileSync(join(dir, "custom.d.ts"), "utf8")).toContain("export interface Env");
  });

  it("rejects an empty --flag= value", () => {
    const dir = project({ fields: {} });
    const result = capture(() => run(["check", "--schema="], dir));
    expect(result.code).toBe(1);
    expect(result.err.join("\n")).toContain("missing value for --schema");
  });

  it("rejects unknown options instead of silently ignoring them", () => {
    const dir = project({ fields: {} });
    const result = capture(() => run(["check", "--stict-file"], dir));
    expect(result.code).toBe(1);
    expect(result.err.join("\n")).toContain("unknown option: --stict-file");
  });

  it("rejects a value on a boolean flag", () => {
    const dir = project({ fields: {} });
    const result = capture(() => run(["check", "--strict=true"], dir));
    expect(result.code).toBe(1);
    expect(result.err.join("\n")).toContain("option --strict does not take a value");
  });

  it("rejects unexpected positional arguments", () => {
    const dir = project({ fields: {} });
    const result = capture(() => run(["check", "extra"], dir));
    expect(result.code).toBe(1);
    expect(result.err.join("\n")).toContain("unexpected argument: extra");
  });

  it("rejects more than one scan target", () => {
    const dir = project({ fields: {} });
    const result = capture(() => run(["scan", "a", "b"], dir));
    expect(result.code).toBe(1);
    expect(result.err.join("\n")).toContain("unexpected argument: b");
  });

  it("rejects a repeated single-value option instead of keeping the last one", () => {
    const dir = project({ fields: {} });
    for (const args of [
      ["check", "--env", "a.env", "--env", "b.env"],
      ["check", "--schema=x.json", "--schema", "y.json"],
    ]) {
      const result = capture(() => run(args, dir));
      expect(result.code).toBe(1);
      expect(result.err.join("\n")).toContain("given more than once");
    }
  });

  it("keeps --exclude repeatable", () => {
    const root = mkdtempSync(join(tmpdir(), "envsentinel-cli-exclude-"));
    for (const name of ["one", "two"]) {
      mkdirSync(join(root, name));
      writeFileSync(join(root, name, "leak.env"), `TOKEN=${FAKE_OPENAI_KEY}\n`);
    }
    const result = capture(() => run(["scan", "--json", "--exclude", "one", "--exclude", "two"], root));
    expect(result.code).toBe(0);
    expect(JSON.parse(result.out.join("\n")).leaks).toEqual([]);
  });

  it("reads -h as a value instead of printing help", () => {
    const dir = project({ fields: {} });
    const result = capture(() => run(["check", "--env", "-h"], dir));
    expect(result.code).toBe(1);
    expect(result.out.join("\n")).not.toContain("Usage:");
    expect(result.err.join("\n")).toContain("missing value for --env");
  });

  it("rejects -o together with --out", () => {
    const dir = project({ fields: {} });
    const result = capture(() => run(["example", "-o", "a.example", "--out", "b.example"], dir));
    expect(result.code).toBe(1);
    expect(result.err.join("\n")).toContain("choose one of -o or --out");
  });

  it("treats everything after -- as a positional", () => {
    const root = mkdtempSync(join(tmpdir(), "envsentinel-cli-dash-"));
    mkdirSync(join(root, "-dash"));
    writeFileSync(join(root, "-dash", ".env"), "PORT=1\n");

    const result = capture(() => run(["scan", "--", "-dash"], root));
    expect(result.code).toBe(0);
    expect(result.out.join("\n")).toContain("no secrets found");
  });
});

describe("duplicate assignments", () => {
  it("warns but keeps the last value", () => {
    const dir = project({ fields: { A: { type: "number" } } });
    writeFileSync(join(dir, ".env"), "A=1\nA=2\n");
    const result = capture(() => run(["check", "--strict-file"], dir));
    expect(result.code).toBe(0);
    expect(result.err.join("\n")).toContain("A: duplicate assignment (2 occurrences; the last one wins)");
    expect(result.out.join("\n")).toContain("ok  1 variables");
  });

  it("validates the last value, not the first", () => {
    const dir = project({ fields: { A: { type: "number" } } });
    writeFileSync(join(dir, ".env"), "A=1\nA=nope\n");
    const result = capture(() => run(["check", "--strict-file"], dir));
    expect(result.code).toBe(1);
    expect(result.err.join("\n")).toContain("A: not a number");
  });

  it("escalates duplicates under --strict and includes them in --json", () => {
    const dir = project({ fields: { A: { type: "number" } } });
    writeFileSync(join(dir, ".env"), "A=1\nA=2\n");
    expect(capture(() => run(["check", "--strict", "--strict-file"], dir)).code).toBe(1);

    const json = capture(() => run(["check", "--json", "--strict-file"], dir));
    const report = JSON.parse(json.out.join("\n"));
    expect(report.ok).toBe(true);
    expect(report.issues.some((issue: { key: string; severity: string }) =>
      issue.key === "A" && issue.severity === "warning")).toBe(true);
  });

  it("reports three occurrences", () => {
    const dir = project({ fields: { A: { type: "string", required: false } } });
    writeFileSync(join(dir, ".env"), "A=1\nA=2\nA=3\n");
    expect(capture(() => run(["check"], dir)).err.join("\n")).toContain("3 occurrences");
  });
});

describe("unreadable env lines", () => {
  it("warns on a line the parser cannot read, by number and reason", () => {
    const dir = project({ fields: { A: { type: "string", required: false } } });
    writeFileSync(join(dir, ".env"), "A=1\nKEY: value\nBAD-KEY=x\n");
    const result = capture(() => run(["check", "--strict-file"], dir));
    expect(result.code).toBe(0);
    expect(result.err.join("\n")).toContain('warn   <line 2>: not an assignment (no "=")');
    expect(result.err.join("\n")).toContain("warn   <line 3>: invalid variable name");
    // The line content never reaches the report.
    expect(result.err.join("\n")).not.toContain("KEY: value");
  });

  it("fails under --strict and appears in --json with its line", () => {
    const dir = project({ fields: { A: { type: "string", required: false } } });
    writeFileSync(join(dir, ".env"), "A=1\nKEY: value\n");
    expect(capture(() => run(["check", "--strict", "--strict-file"], dir)).code).toBe(1);

    const json = capture(() => run(["check", "--json", "--strict-file"], dir));
    const report = JSON.parse(json.out.join("\n"));
    expect(report.ok).toBe(true);
    expect(report.issues).toContainEqual({
      key: "<line 2>",
      message: 'not an assignment (no "=")',
      severity: "warning",
      line: 2,
    });
  });

  it("annotates the line in --github output", () => {
    const dir = project({ fields: { A: { type: "string", required: false } } });
    writeFileSync(join(dir, ".env"), "A=1\n=oops\n");
    const result = capture(() => run(["check", "--github", "--strict-file"], dir));
    expect(result.out.join("\n")).toContain(
      '::warning file=.env,line=2,title=envsentinel::<line 2>: missing variable name before "="',
    );
  });
});

describe("cli command surface", () => {
  it("prints the version", () => {
    const result = capture(() => run(["--version"]));
    expect(result.code).toBe(0);
    expect(result.out.join("\n")).toMatch(/^\d+\.\d+\.\d+$/m);
  });

  it("prints MCP help and refuses to run the stdio server through run()", () => {
    const help = capture(() => run(["mcp", "--help"]));
    expect(help.code).toBe(0);
    expect(help.out.join("\n")).toContain("Model Context Protocol server");

    const refused = capture(() => run(["mcp"]));
    expect(refused.code).toBe(1);
    expect(refused.err.join("\n")).toContain("stdio server");
  });

  it("rejects an unknown command", () => {
    const result = capture(() => run(["nope"]));
    expect(result.code).toBe(1);
    expect(result.err.join("\n")).toContain("unknown command: nope");
  });

  it("rejects an inherited Object member as a command", () => {
    for (const name of ["constructor", "toString", "hasOwnProperty", "__proto__"]) {
      const result = capture(() => run([name]));
      expect(result.code).toBe(1);
      expect(result.err.join("\n")).toContain(`unknown command: ${name}`);
    }
  });

  it("fails diff when the example file is missing", () => {
    const dir = project({ fields: {} });
    const result = capture(() => run(["diff"], dir));
    expect(result.code).toBe(1);
    expect(result.err.join("\n")).toContain("missing .env.example");
  });

  it("keeps diff successful when there are only extra keys", () => {
    const dir = project({ fields: {} });
    writeFileSync(join(dir, ".env.example"), "A=1\n");
    writeFileSync(join(dir, ".env"), "A=1\nB=2\n");
    const result = capture(() => run(["diff"], dir));
    expect(result.code).toBe(0);
    expect(result.err.join("\n")).toContain("extra    B");
  });

  it("prints the success line for a clean scan", () => {
    const dir = project({ fields: {} });
    writeFileSync(join(dir, "ok.env"), "PORT=1\n");
    const result = capture(() => run(["scan"], dir));
    expect(result.code).toBe(0);
    expect(result.out.join("\n")).toContain("no secrets found");
  });

  it("keeps stderr quiet when scan prints JSON", () => {
    const dir = project({ fields: {} });
    writeFileSync(join(dir, "leak.env"), `TOKEN=${FAKE_OPENAI_KEY}\n`);
    const result = capture(() => run(["scan", "--json"], dir));
    expect(result.code).toBe(1);
    expect(result.err).toEqual([]);
    const report = JSON.parse(result.out.join("\n"));
    expect(report.ok).toBe(false);
    expect(report.leaks).toHaveLength(1);
  });

  it("excludes files and directories from a scan, repeatably", () => {
    const dir = mkdtempSync(join(tmpdir(), "envsentinel-cli-exclude-"));
    mkdirSync(join(dir, "fixtures"), { recursive: true });
    writeFileSync(join(dir, "keep.env"), "A=1\n");
    writeFileSync(join(dir, "fixtures", "leak.env"), `TOKEN=${FAKE_OPENAI_KEY}\n`);
    writeFileSync(join(dir, "skip.env"), `TOKEN=${FAKE_OPENAI_KEY}\n`);

    const result = capture(() => run(["scan", "--json", "--exclude", "fixtures", "--exclude=skip.env"], dir));
    expect(result.code).toBe(0);
    const report = JSON.parse(result.out.join("\n"));
    expect(report.leaks).toEqual([]);
    expect(report.filesScanned).toBe(1);
  });

  it("reports an explicitly scanned file that is excluded", () => {
    const dir = mkdtempSync(join(tmpdir(), "envsentinel-cli-exclude-file-"));
    writeFileSync(join(dir, "leak.env"), `TOKEN=${FAKE_OPENAI_KEY}\n`);
    const result = capture(() => run(["scan", "leak.env", "--exclude", "leak.env"], dir));
    expect(result.code).toBe(1);
    expect(result.err.join("\n")).toContain("scan target is excluded: leak.env");
  });

  it("prints SARIF for scan --sarif with a quiet stderr", () => {
    const dir = project({ fields: {} });
    writeFileSync(join(dir, "leak.env"), `TOKEN=${FAKE_OPENAI_KEY}\n`);
    const result = capture(() => run(["scan", "--sarif"], dir));
    expect(result.code).toBe(1);
    expect(result.err).toEqual([]);
    const log = JSON.parse(result.out.join("\n"));
    expect(log.version).toBe("2.1.0");
    expect(log.runs[0].results).toHaveLength(1);
    expect(log.runs[0].results[0].ruleId).toBe("openai-key");
    expect(log.runs[0].results[0].locations[0].physicalLocation.region.startLine).toBe(1);
    expect(result.out.join("\n")).not.toContain(FAKE_OPENAI_KEY);
  });

  it("rejects --json together with --sarif", () => {
    const dir = project({ fields: {} });
    const result = capture(() => run(["scan", "--json", "--sarif"], dir));
    expect(result.code).toBe(1);
    expect(result.err.join("\n")).toContain("choose one of --json or --sarif");
  });

  it("does not count unreadable files as scanned", () => {
    // root can read mode-000 files, so the failure cannot be simulated there.
    if (process.getuid?.() === 0) return;
    const dir = mkdtempSync(join(tmpdir(), "envsentinel-cli-unreadable-"));
    writeFileSync(join(dir, "ok.env"), "PORT=1\n");
    writeFileSync(join(dir, "locked.env"), "PORT=2\n", { mode: 0o000 });

    const result = capture(() => run(["scan", "--json"], dir));
    expect(result.code).toBe(0);
    const report = JSON.parse(result.out.join("\n"));
    expect(report.filesScanned).toBe(1);
  });

  it("reports a missing scan target", () => {
    const dir = project({ fields: {} });
    const result = capture(() => run(["scan", "does-not-exist"], dir));
    expect(result.code).toBe(1);
    expect(result.err.join("\n")).toContain("scan target not found: does-not-exist");
  });

  it("reports an unreadable env file path", () => {
    const dir = project({ fields: {} });
    mkdirSync(join(dir, ".env"));
    const result = capture(() => run(["check"], dir));
    expect(result.code).toBe(1);
    expect(result.err.join("\n")).toContain(".env: cannot read env file");
  });

  it("checks a multi-line quoted value from .env", () => {
    const dir = project({ fields: { CONFIG: { type: "json", required: true } } });
    writeFileSync(join(dir, ".env"), `CONFIG='{\n  "a": 1\n}'\n`);
    const result = capture(() => run(["check"], dir));
    expect(result.code).toBe(0);
    expect(result.out.join("\n")).toContain("ok  1 variables");
  });

  it("prefixes diff read errors with the file name", () => {
    const dir = project({ fields: {} });
    writeFileSync(join(dir, ".env.example"), "A=1\n");
    mkdirSync(join(dir, ".env"));
    const result = capture(() => run(["diff"], dir));
    expect(result.code).toBe(1);
    expect(result.err.join("\n")).toContain(".env: cannot read");
    expect(result.err.join("\n")).not.toMatch(/^EISDIR/m);
  });

  it("prints example and types to stdout with -o -", () => {
    const dir = project({ fields: { PORT: { type: "number", default: "3000" } } });

    const example = capture(() => run(["example", "-o", "-"], dir));
    expect(example.code).toBe(0);
    expect(example.out.join("\n")).toContain("PORT=3000");
    expect(existsSync(join(dir, "-"))).toBe(false);

    const types = capture(() => run(["types", "--out", "-"], dir));
    expect(types.code).toBe(0);
    expect(types.out.join("\n")).toContain("PORT: number;");
    expect(existsSync(join(dir, "-"))).toBe(false);
  });

  it("checks generated output without writing it", () => {
    const dir = project({ fields: { PORT: { type: "number", default: "3000" } } });
    expect(capture(() => run(["example"], dir)).code).toBe(0);

    const current = capture(() => run(["example", "--check"], dir));
    expect(current.code).toBe(0);
    expect(current.out.join("\n")).toContain("ok  .env.example is up to date");

    writeFileSync(join(dir, ".env.example"), "# outdated\n");
    const stale = capture(() => run(["example", "--check"], dir));
    expect(stale.code).toBe(1);
    expect(stale.err.join("\n")).toContain("stale  .env.example (run: envsentinel example)");
    // --check never rewrites the stale file.
    expect(readFileSync(join(dir, ".env.example"), "utf8")).toBe("# outdated\n");

    const missing = capture(() => run(["types", "--check"], dir));
    expect(missing.code).toBe(1);
    expect(missing.err.join("\n")).toContain("missing env.d.ts");
  });

  it("rejects --check with stdout and reports read errors", () => {
    const dir = project({ fields: {} });
    const stdout = capture(() => run(["example", "--check", "-o", "-"], dir));
    expect(stdout.code).toBe(1);
    expect(stdout.err.join("\n")).toContain("--check cannot be combined with -o -");

    mkdirSync(join(dir, ".env.example"));
    const unreadable = capture(() => run(["example", "--check"], dir));
    expect(unreadable.code).toBe(1);
    expect(unreadable.err.join("\n")).toContain(".env.example: cannot read file");
  });

  it("prefixes output write errors with the output path", () => {
    const dir = project({ fields: {} });
    const result = capture(() => run(["example", "-o", "missing/dir/.env.example"], dir));
    expect(result.code).toBe(1);
    expect(result.err.join("\n")).toContain("missing/dir/.env.example: cannot write file");
    expect(result.err.join("\n")).not.toMatch(/^ENOENT/m);
  });

  it("refuses to write generated output over an env file", () => {
    const dir = project({ fields: { PORT: { type: "number", default: "3000" } } });
    const env = "SECRET=keep-me\n";
    writeFileSync(join(dir, ".env"), env);

    const example = capture(() => run(["example", "-o", ".env"], dir));
    expect(example.code).toBe(1);
    expect(example.err.join("\n")).toContain("refusing to overwrite the env file .env");
    expect(readFileSync(join(dir, ".env"), "utf8")).toBe(env);

    const types = capture(() => run(["types", "-o", ".env.local"], dir));
    expect(types.code).toBe(1);
    expect(existsSync(join(dir, ".env.local"))).toBe(false);

    const baseline = capture(() => run(["scan", "--write-baseline", ".env"], dir));
    expect(baseline.code).toBe(1);
    expect(baseline.err.join("\n")).toContain("refusing to overwrite the env file .env");
    expect(readFileSync(join(dir, ".env"), "utf8")).toBe(env);
  });

  it("refuses an output symlink that resolves to an env file", () => {
    const dir = project({ fields: {} });
    const env = "SECRET=keep-me\n";
    writeFileSync(join(dir, ".env"), env);
    symlinkSync(join(dir, ".env"), join(dir, "output.txt"));

    const result = capture(() => run(["example", "-o", "output.txt"], dir));
    expect(result.code).toBe(1);
    expect(result.err.join("\n")).toContain("refusing to overwrite the env file output.txt");
    expect(readFileSync(join(dir, ".env"), "utf8")).toBe(env);
  });

  it("refuses a dangling output symlink that points at an env file", () => {
    const dir = project({ fields: { A: { type: "string", default: "1" } } });
    symlinkSync(join(dir, ".env"), join(dir, "output.txt"));

    const result = capture(() => run(["example", "-o", "output.txt"], dir));
    expect(result.code).toBe(1);
    expect(result.err.join("\n")).toContain("refusing to overwrite the env file output.txt");
    expect(existsSync(join(dir, ".env"))).toBe(false);
  });

  it("refuses an output symlink chain too long to resolve", () => {
    const dir = project({ fields: { A: { type: "string", default: "1" } } });
    const keep = "important\n";
    writeFileSync(join(dir, "important.txt"), keep);
    // Longer than the resolver's cap: the chain cannot be followed to the end,
    // so the write has to be refused instead of landing on the target unseen.
    let previous = "important.txt";
    for (let hop = 1; hop <= 34; hop += 1) {
      symlinkSync(previous, join(dir, `hop${hop}`));
      previous = `hop${hop}`;
    }

    const result = capture(() => run(["example", "-o", "hop34"], dir));
    expect(result.code).toBe(1);
    expect(result.err.join("\n")).toContain(
      "refusing to overwrite hop34: its symlink chain is too long",
    );
    expect(readFileSync(join(dir, "important.txt"), "utf8")).toBe(keep);
  });

  it("refuses to write through a hardlink", () => {
    const dir = project({ fields: { A: { type: "string", default: "1" } } });
    const env = "SECRET=keep-me\n";
    writeFileSync(join(dir, ".env"), env);
    linkSync(join(dir, ".env"), join(dir, "output.txt"));

    const result = capture(() => run(["example", "-o", "output.txt"], dir));
    expect(result.code).toBe(1);
    expect(result.err.join("\n")).toContain("refusing to overwrite output.txt: it is hardlinked");
    expect(readFileSync(join(dir, ".env"), "utf8")).toBe(env);
  });

  it("reports an output path that is a directory as a directory, not a hardlink", () => {
    const dir = project({ fields: { A: { type: "string", default: "1" } } });
    mkdirSync(join(dir, "outdir"));

    for (const argv of [
      ["example", "-o", "outdir"],
      ["types", "-o", "outdir"],
    ]) {
      const result = capture(() => run(argv, dir));
      expect(result.code).toBe(1);
      expect(result.err.join("\n")).toContain("refusing to overwrite outdir: it is a directory");
      expect(result.err.join("\n")).not.toContain("hardlinked");
    }
  });

  it("fails example without writing when no placeholder satisfies the schema", () => {
    const dir = project({ fields: { URL: { type: "url", maxLength: 5 } } });
    const result = capture(() => run(["example"], dir));
    expect(result.code).toBe(1);
    expect(result.err.join("\n")).toContain("cannot generate an example value for field URL");
    expect(existsSync(join(dir, ".env.example"))).toBe(false);
  });

  it("fills missing schema keys from process.env", () => {
    const key = "ENVSENTINEL_CLI_FROM_OS";
    const dir = project({ fields: { [key]: { type: "string", required: true } } });
    const previous = process.env[key];
    process.env[key] = "from-os";
    try {
      expect(capture(() => run(["check"], dir)).code).toBe(0);
      expect(capture(() => run(["check", "--strict-file"], dir)).code).toBe(1);
    } finally {
      if (previous === undefined) delete process.env[key];
      else process.env[key] = previous;
    }
  });

  it("prints general help for a subcommand -h", () => {
    const result = capture(() => run(["scan", "-h"]));
    expect(result.code).toBe(0);
    expect(result.out.join("\n")).toContain("Usage:");
  });
});

describe("diff --json", () => {
  it("prints one object and keeps stderr quiet", () => {
    const dir = project({ fields: {} });
    writeFileSync(join(dir, ".env.example"), "A=1\nB=2\n");
    writeFileSync(join(dir, ".env"), "B=2\nC=3\n");

    const result = capture(() => run(["diff", "--json"], dir));
    expect(result.code).toBe(1);
    expect(result.err).toEqual([]);
    expect(JSON.parse(result.out.join("\n"))).toEqual({
      ok: false,
      example: ".env.example",
      env: ".env",
      missing: ["A"],
      extra: ["C"],
    });
  });

  it("is ok when there are only extra keys", () => {
    const dir = project({ fields: {} });
    writeFileSync(join(dir, ".env.example"), "A=1\n");
    writeFileSync(join(dir, ".env"), "A=1\nB=2\n");

    const result = capture(() => run(["diff", "--json"], dir));
    expect(result.code).toBe(0);
    const report = JSON.parse(result.out.join("\n"));
    expect(report.ok).toBe(true);
    expect(report.extra).toEqual(["B"]);
  });

  it("keeps a missing example a plain error", () => {
    const dir = project({ fields: {} });
    const result = capture(() => run(["diff", "--json"], dir));
    expect(result.code).toBe(1);
    expect(result.out).toEqual([]);
    expect(result.err.join("\n")).toContain("missing .env.example");
  });

  it("prints one aggregate object in --workspace mode", () => {
    const dir = mkdtempSync(join(tmpdir(), "envsentinel-diff-ws-"));
    writeFileSync(join(dir, "envsentinel.workspace.json"), JSON.stringify({ packages: ["apps/*"] }));
    mkdirSync(join(dir, "apps", "api"), { recursive: true });
    mkdirSync(join(dir, "apps", "web"), { recursive: true });
    writeFileSync(join(dir, "apps", "api", ".env.example"), "A=1\n");
    writeFileSync(join(dir, "apps", "api", ".env"), "A=1\n");
    writeFileSync(join(dir, "apps", "web", ".env"), "B=1\n");

    const result = capture(() => run(["diff", "--workspace", "--json"], dir));
    expect(result.code).toBe(1);
    const report = JSON.parse(result.out.join("\n"));
    expect(report.ok).toBe(false);
    expect(report.packages).toEqual([
      { package: "apps/api", ok: true, example: ".env.example", env: ".env", missing: [], extra: [] },
      { package: "apps/web", ok: false, error: "missing .env.example" },
    ]);
  });
});

describe("check --expand", () => {
  function expandable(): string {
    const dir = project({
      fields: {
        PORT: { type: "number" },
        DATABASE_URL: { type: "url" },
      },
    });
    writeFileSync(
      join(dir, ".env"),
      "BASE_PORT=4000\nHOST=db.local\nPORT=${BASE_PORT}\nDATABASE_URL=postgres://${HOST}:5432/app\n",
    );
    return dir;
  }

  it("resolves references before validating", () => {
    const dir = expandable();

    // Without the flag the file is validated exactly as written.
    expect(capture(() => run(["check", "--strict-file"], dir)).code).toBe(1);
    const expanded = capture(() => run(["check", "--expand", "--strict-file"], dir));
    expect(expanded.code).toBe(0);
    expect(expanded.out.join("\n")).toContain("ok  2 variables");
  });

  it("uses process.env as a fallback unless --strict-file", () => {
    const dir = project({ fields: { PORT: { type: "number" } } });
    writeFileSync(join(dir, ".env"), "PORT=${ENVSENTINEL_EXPAND_OS}\n");
    const previous = process.env.ENVSENTINEL_EXPAND_OS;
    process.env.ENVSENTINEL_EXPAND_OS = "5000";
    try {
      expect(capture(() => run(["check", "--expand", "--strict-file"], dir)).code).toBe(1);
      expect(capture(() => run(["check", "--expand"], dir)).code).toBe(0);
    } finally {
      if (previous === undefined) delete process.env.ENVSENTINEL_EXPAND_OS;
      else process.env.ENVSENTINEL_EXPAND_OS = previous;
    }
  });

  it("reports an undefined reference as a warning with its line", () => {
    const dir = project({ fields: { A: { type: "string", required: false } } });
    writeFileSync(join(dir, ".env"), "A=${MISSING}\n");

    const result = capture(() => run(["check", "--expand", "--json", "--strict-file"], dir));
    expect(result.code).toBe(0);
    const report = JSON.parse(result.out.join("\n"));
    expect(report.ok).toBe(true);
    expect(report.issues).toEqual([
      { key: "A", message: "undefined variable (MISSING)", severity: "warning", line: 1 },
    ]);
    expect(JSON.stringify(report)).not.toContain("${MISSING}");
  });

  it("fails on the warning with --strict", () => {
    const dir = project({ fields: { A: { type: "string", required: false } } });
    writeFileSync(join(dir, ".env"), "A=${MISSING}\n");

    const result = capture(() => run(["check", "--expand", "--strict", "--strict-file"], dir));
    expect(result.code).toBe(1);
    expect(result.err.join("\n")).toContain("warn   A: undefined variable (MISSING)");
    expect(result.err.join("\n")).toContain("--strict: warnings are not allowed");
  });

  it("annotates the warning with --github", () => {
    const dir = project({ fields: { A: { type: "string", required: false } } });
    writeFileSync(join(dir, ".env"), "A=${MISSING}\n");

    const result = capture(() => run(["check", "--expand", "--github", "--strict-file"], dir));
    expect(result.code).toBe(0);
    expect(result.out.join("\n")).toContain(
      "::warning file=.env,line=1,title=envsentinel::A: undefined variable (MISSING)",
    );
  });

  it("is only accepted by check", () => {
    const dir = project({ fields: {} });
    const result = capture(() => run(["example", "--expand"], dir));
    expect(result.code).toBe(1);
    expect(result.err.join("\n")).toContain("unknown option: --expand");
  });

  it("is listed in the help text", () => {
    const help = capture(() => run(["check", "--help"]));
    expect(help.out.join("\n")).toContain("--expand");
  });
});

describe("prototype-named keys", () => {
  it("checks, fixes, and re-inits without losing them", () => {
    const dir = project(
      JSON.parse(
        '{"fields":{"__proto__":{"type":"string","default":"x"},"constructor":{"type":"number","default":"42"}}}',
      ),
    );

    const first = capture(() => run(["check", "--fix"], dir));
    expect(first.code).toBe(0);
    expect(readFileSync(join(dir, ".env"), "utf8")).toBe("__proto__=x\nconstructor=42\n");

    const second = capture(() => run(["check", "--strict-file"], dir));
    expect(second.code).toBe(0);
    expect(second.out.join("\n")).toContain("ok  2 variables");

    expect(capture(() => run(["init", "--force"], dir)).code).toBe(0);
    const inferred = JSON.parse(readFileSync(join(dir, "env.schema.json"), "utf8"));
    expect(Object.keys(inferred.fields).sort()).toEqual(["__proto__", "constructor"]);
    expect(capture(() => run(["check", "--strict-file"], dir)).code).toBe(0);
  });
});
