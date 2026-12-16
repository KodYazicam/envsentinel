import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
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

  it("prints help for a subcommand", () => {
    const result = capture(() => run(["check", "--help"]));
    expect(result.code).toBe(0);
    expect(result.out.join("\n")).toContain("Usage:");
  });
});
