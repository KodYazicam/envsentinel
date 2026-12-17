import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { run } from "../src/cli.js";
import { scanSecrets } from "../src/mcp-tools.js";
import { isIgnoredPath, loadIgnoreRules } from "../src/project.js";

// Assembled at runtime: this file is scanned by `envsentinel scan .` too.
const FAKE_KEY = ["sk-", "abcdefghijklmnopqrstuvwxyz123456"].join("");

function temp(prefix: string): string {
  return mkdtempSync(join(tmpdir(), `envsentinel-ignore-${prefix}-`));
}

function writeIgnore(dir: string, lines: string[]): void {
  writeFileSync(join(dir, ".envsentinelignore"), `${lines.join("\n")}\n`);
}

function capture() {
  const logs: string[] = [];
  const errors: string[] = [];
  const origLog = console.log;
  const origError = console.error;
  console.log = (msg?: unknown) => logs.push(String(msg ?? ""));
  console.error = (msg?: unknown) => errors.push(String(msg ?? ""));
  return {
    logs,
    errors,
    restore() {
      console.log = origLog;
      console.error = origError;
    },
  };
}

describe("ignore file", () => {
  it("reads patterns and skips comments, blank lines, and empty files", () => {
    const dir = temp("read");
    writeIgnore(dir, ["# a comment", "", "fixtures", "  apps/*/generated  "]);
    expect(loadIgnoreRules(dir)?.patterns).toEqual([
      { parts: ["fixtures"], negated: false },
      { parts: ["apps", "*", "generated"], negated: false },
    ]);

    writeIgnore(dir, ["# only comments", ""]);
    expect(loadIgnoreRules(dir)).toBeUndefined();
    expect(loadIgnoreRules(temp("missing"))).toBeUndefined();

    // A classic-Mac (lone CR) file is still one pattern per line.
    writeFileSync(join(dir, ".envsentinelignore"), "fixtures\rgenerated\r");
    expect(loadIgnoreRules(dir)?.patterns).toEqual([
      { parts: ["fixtures"], negated: false },
      { parts: ["generated"], negated: false },
    ]);
  });

  it("re-includes a path with a later ! pattern", () => {
    const dir = temp("negation");
    writeIgnore(dir, ["fixtures", "!fixtures/keep.env"]);
    const rules = loadIgnoreRules(dir);
    expect(isIgnoredPath(join(dir, "fixtures", "drop.env"), rules)).toBe(true);
    expect(isIgnoredPath(join(dir, "fixtures", "keep.env"), rules)).toBe(false);
    // Only the named file comes back; the rest of the tree stays ignored.
    expect(isIgnoredPath(join(dir, "fixtures", "deep", "keep.env"), rules)).toBe(true);

    // The last matching pattern wins, so order matters.
    writeIgnore(dir, ["!fixtures/keep.env", "fixtures"]);
    expect(isIgnoredPath(join(dir, "fixtures", "keep.env"), loadIgnoreRules(dir))).toBe(true);

    // A negation on its own ignores nothing.
    writeIgnore(dir, ["!fixtures/keep.env"]);
    expect(isIgnoredPath(join(dir, "fixtures", "keep.env"), loadIgnoreRules(dir))).toBe(false);

    // "./!name" addresses a literal name that starts with "!".
    writeIgnore(dir, ["./!fixtures"]);
    expect(isIgnoredPath(join(dir, "!fixtures", "a.env"), loadIgnoreRules(dir))).toBe(true);
  });

  it("matches a directory pattern against the whole subtree", () => {
    const dir = temp("subtree");
    writeIgnore(dir, ["fixtures"]);
    const rules = loadIgnoreRules(dir);
    expect(isIgnoredPath(join(dir, "fixtures"), rules)).toBe(true);
    expect(isIgnoredPath(join(dir, "fixtures", "deep", "leak.env"), rules)).toBe(true);
    expect(isIgnoredPath(join(dir, "src", "app.env"), rules)).toBe(false);
    // The base directory itself is never ignored, and neither is anything outside it.
    expect(isIgnoredPath(dir, rules)).toBe(false);
    expect(isIgnoredPath(join(dir, "..", "fixtures", "leak.env"), rules)).toBe(false);
    expect(isIgnoredPath(join(dir, "fixtures", "leak.env"), undefined)).toBe(false);
  });

  it("treats a name that only starts with dots as inside the base", () => {
    const dir = temp("dotdot");
    writeIgnore(dir, ["..fixtures", "..env"]);
    const rules = loadIgnoreRules(dir);
    // "..fixtures" is a normal directory name, not the parent directory.
    expect(isIgnoredPath(join(dir, "..fixtures", "a.env"), rules)).toBe(true);
    expect(isIgnoredPath(join(dir, "..env"), rules)).toBe(true);
    // A real parent path still leaves the base and is never matched.
    expect(isIgnoredPath(join(dir, "..", "fixtures", "a.env"), rules)).toBe(false);
  });

  it("matches * inside a single path segment only", () => {
    const dir = temp("star");
    writeIgnore(dir, ["apps/*/generated", "*.local.env"]);
    const rules = loadIgnoreRules(dir);
    expect(isIgnoredPath(join(dir, "apps", "api", "generated", "x.json"), rules)).toBe(true);
    expect(isIgnoredPath(join(dir, "apps", "api", "src", "x.json"), rules)).toBe(false);
    expect(isIgnoredPath(join(dir, "apps", "a", "b", "generated", "x.json"), rules)).toBe(false);
    expect(isIgnoredPath(join(dir, "config.local.env"), rules)).toBe(true);
    expect(isIgnoredPath(join(dir, "nested", "config.local.env"), rules)).toBe(false);
  });

  it("matches ** across any number of path segments", () => {
    const dir = temp("double-star");
    writeIgnore(dir, ["**/fixtures", "apps/**/generated", "logs/**"]);
    const rules = loadIgnoreRules(dir);
    expect(isIgnoredPath(join(dir, "fixtures", "a.env"), rules)).toBe(true);
    expect(isIgnoredPath(join(dir, "apps", "fixtures", "a.env"), rules)).toBe(true);
    expect(isIgnoredPath(join(dir, "apps", "web", "fixtures", "deep", "a.env"), rules)).toBe(true);
    expect(isIgnoredPath(join(dir, "apps", "api", "generated", "x.json"), rules)).toBe(true);
    expect(isIgnoredPath(join(dir, "apps", "generated", "x.json"), rules)).toBe(true);
    expect(isIgnoredPath(join(dir, "apps", "api", "src", "x.json"), rules)).toBe(false);
    // A trailing ** covers the directory itself and everything below it.
    expect(isIgnoredPath(join(dir, "logs"), rules)).toBe(true);
    expect(isIgnoredPath(join(dir, "logs", "old", "x.log"), rules)).toBe(true);
    // Still relative to the base: a pattern never reaches outside it.
    expect(isIgnoredPath(join(dir, "..", "fixtures", "a.env"), rules)).toBe(false);
    expect(isIgnoredPath(join(dir, "src", "fixtures.env"), rules)).toBe(false);
  });

  it("handles a standalone ** and deep paths without exponential backtracking", () => {
    const dir = temp("star-star-all");
    writeIgnore(dir, ["**"]);
    const rules = loadIgnoreRules(dir);
    expect(isIgnoredPath(join(dir, "a", "b", "c"), rules)).toBe(true);
    // The base itself is never ignored.
    expect(isIgnoredPath(dir, rules)).toBe(false);

    writeIgnore(dir, ["**/**/**/**/**/**/x"]);
    const deep = join(dir, ...Array.from({ length: 60 }, (_, index) => `d${index}`), "y");
    expect(isIgnoredPath(deep, loadIgnoreRules(dir))).toBe(false);
  });

  it("is shared by the CLI scan and the MCP scan_secrets tool", () => {
    const dir = temp("shared");
    mkdirSync(join(dir, "fixtures"));
    writeFileSync(join(dir, "fixtures", "leak.env"), `TOKEN=${FAKE_KEY}\n`);
    writeFileSync(join(dir, "app.env"), `TOKEN=${FAKE_KEY}\n`);
    writeIgnore(dir, ["fixtures"]);

    const out = capture();
    try {
      expect(run(["scan", "--json"], dir)).toBe(1);
      const report = JSON.parse(out.logs.at(-1) as string);
      expect(report.leaks).toEqual([
        { file: "app.env", line: 1, kind: "openai-key", key: "TOKEN" },
      ]);

      const mcp = scanSecrets({ root: dir });
      expect(mcp.leaks.map((leak) => leak.file)).toEqual(["app.env"]);
    } finally {
      out.restore();
    }
  });

  it("ignores the fixtures directory once the ignore file covers it", () => {
    const dir = temp("covered");
    mkdirSync(join(dir, "fixtures"));
    writeFileSync(join(dir, "fixtures", "leak.env"), `TOKEN=${FAKE_KEY}\n`);
    writeIgnore(dir, ["fixtures/"]);

    const out = capture();
    try {
      expect(run(["scan", "--json"], dir)).toBe(0);
      expect(JSON.parse(out.logs.at(-1) as string).leaks).toEqual([]);
    } finally {
      out.restore();
    }
  });

  it("re-includes one file inside an ignored directory for the CLI and MCP", () => {
    const dir = temp("negation-scan");
    mkdirSync(join(dir, "fixtures"));
    writeFileSync(join(dir, "fixtures", "drop.env"), `TOKEN=${FAKE_KEY}\n`);
    writeFileSync(join(dir, "fixtures", "keep.env"), `TOKEN=${FAKE_KEY}\n`);
    writeIgnore(dir, ["fixtures", "!fixtures/keep.env"]);

    const out = capture();
    try {
      expect(run(["scan", "--json"], dir)).toBe(1);
      expect(
        JSON.parse(out.logs.at(-1) as string).leaks.map((leak: { file: string }) => leak.file),
      ).toEqual(["fixtures/keep.env"]);
      expect(scanSecrets({ root: dir }).leaks.map((leak) => leak.file)).toEqual([
        "fixtures/keep.env",
      ]);
    } finally {
      out.restore();
    }
  });

  it("lets --exclude override a re-included file", () => {
    const dir = temp("negation-exclude");
    mkdirSync(join(dir, "fixtures"));
    writeFileSync(join(dir, "fixtures", "keep.env"), `TOKEN=${FAKE_KEY}\n`);
    writeIgnore(dir, ["fixtures", "!fixtures/keep.env"]);

    const out = capture();
    try {
      expect(run(["scan", "--json", "--exclude", "fixtures/keep.env"], dir)).toBe(0);
    } finally {
      out.restore();
    }
  });

  it("adds to --exclude instead of replacing it", () => {
    const dir = temp("additive");
    mkdirSync(join(dir, "fixtures"));
    mkdirSync(join(dir, "vendor-drop"));
    writeFileSync(join(dir, "fixtures", "a.env"), `TOKEN=${FAKE_KEY}\n`);
    writeFileSync(join(dir, "vendor-drop", "b.env"), `TOKEN=${FAKE_KEY}\n`);
    writeIgnore(dir, ["fixtures"]);

    const out = capture();
    try {
      expect(run(["scan", "--json", "--exclude", "vendor-drop"], dir)).toBe(0);
    } finally {
      out.restore();
    }
  });

  it("still scans a file named explicitly on the command line", () => {
    const dir = temp("explicit");
    mkdirSync(join(dir, "fixtures"));
    writeFileSync(join(dir, "fixtures", "leak.env"), `TOKEN=${FAKE_KEY}\n`);
    writeIgnore(dir, ["fixtures"]);

    const out = capture();
    try {
      expect(run(["scan", "--json", join("fixtures", "leak.env")], dir)).toBe(1);
    } finally {
      out.restore();
    }
  });
});

const gitAvailable = (() => {
  try {
    execFileSync("git", ["--version"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
})();

function gitRepo(): string {
  const dir = temp("git");
  execFileSync("git", ["init", "-q", dir]);
  execFileSync("git", ["config", "user.email", "test@example.com"], { cwd: dir });
  execFileSync("git", ["config", "user.name", "Test User"], { cwd: dir });
  execFileSync("git", ["config", "commit.gpgsign", "false"], { cwd: dir });
  return dir;
}

describe.skipIf(!gitAvailable)("ignore file with git modes", () => {
  it("skips staged files", () => {
    const dir = gitRepo();
    mkdirSync(join(dir, "fixtures"));
    writeFileSync(join(dir, "fixtures", "leak.env"), `TOKEN=${FAKE_KEY}\n`);
    writeFileSync(join(dir, "app.env"), `TOKEN=${FAKE_KEY}\n`);
    writeIgnore(dir, ["fixtures"]);
    execFileSync("git", ["add", "--", "."], { cwd: dir });

    const out = capture();
    try {
      expect(run(["scan", "--staged", "--json"], dir)).toBe(1);
      expect(JSON.parse(out.logs.at(-1) as string).leaks.map((leak: { file: string }) => leak.file)).toEqual([
        "app.env",
      ]);
    } finally {
      out.restore();
    }
  });

  it("skips files changed since a ref", () => {
    const dir = gitRepo();
    mkdirSync(join(dir, "fixtures"));
    writeFileSync(join(dir, "fixtures", "leak.env"), "TOKEN=clean\n");
    writeFileSync(join(dir, "app.env"), "TOKEN=clean\n");
    execFileSync("git", ["add", "--", "."], { cwd: dir });
    execFileSync("git", ["commit", "-qm", "base"], { cwd: dir });
    writeFileSync(join(dir, "fixtures", "leak.env"), `TOKEN=${FAKE_KEY}\n`);
    writeFileSync(join(dir, "app.env"), `TOKEN=${FAKE_KEY}\n`);
    writeIgnore(dir, ["fixtures"]);

    const out = capture();
    try {
      expect(run(["scan", "--since", "HEAD", "--json"], dir)).toBe(1);
      expect(JSON.parse(out.logs.at(-1) as string).leaks.map((leak: { file: string }) => leak.file)).toEqual([
        "app.env",
      ]);
    } finally {
      out.restore();
    }
  });
});
