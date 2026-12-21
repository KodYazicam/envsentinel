import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { run } from "../src/cli.js";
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

const gitAvailable = (() => {
  try {
    execFileSync("git", ["--version"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
})();

function gitRepo(): string {
  const dir = mkdtempSync(join(tmpdir(), "envsentinel-staged-"));
  execFileSync("git", ["init", "-q", dir]);
  execFileSync("git", ["config", "user.email", "test@example.com"], { cwd: dir });
  execFileSync("git", ["config", "user.name", "Test User"], { cwd: dir });
  execFileSync("git", ["config", "commit.gpgsign", "false"], { cwd: dir });
  return dir;
}

function stage(dir: string, ...paths: string[]): void {
  execFileSync("git", ["add", "--", ...paths], { cwd: dir });
}

describe.skipIf(!gitAvailable)("scan --staged", () => {
  it("applies the built-in skip list", () => {
    const dir = gitRepo();
    mkdirSync(join(dir, "node_modules", "dep"), { recursive: true });
    writeFileSync(join(dir, "node_modules", "dep", "leak.env"), `TOKEN=${FAKE_OPENAI_KEY}\n`);
    writeFileSync(join(dir, "app.env"), "PORT=1\n");
    execFileSync("git", ["add", "-f", "--", "."], { cwd: dir });

    const result = capture(() => run(["scan", "--staged", "--json"], dir));
    expect(result.code).toBe(0);
    expect(JSON.parse(result.out.join("\n")).filesScanned).toBe(1);
  });

  it("scans a staged typechange from a symlink to a regular file", () => {
    const dir = gitRepo();
    writeFileSync(join(dir, "clean.env"), "TOKEN=clean\n");
    symlinkSync("clean.env", join(dir, "leak.env"));
    execFileSync("git", ["add", "-A"], { cwd: dir });
    execFileSync("git", ["commit", "-q", "-m", "init"], { cwd: dir });
    rmSync(join(dir, "leak.env"));
    writeFileSync(join(dir, "leak.env"), `TOKEN=${FAKE_OPENAI_KEY}\n`);
    stage(dir, "leak.env");

    const result = capture(() => run(["scan", "--staged", "--json"], dir));
    expect(result.code).toBe(1);
    expect(
      JSON.parse(result.out.join("\n")).leaks.map((leak: { file: string }) => leak.file),
    ).toEqual(["leak.env"]);
  });

  it("scans the index, not the working tree", () => {
    const dir = gitRepo();
    writeFileSync(join(dir, "leak.env"), `TOKEN=${FAKE_OPENAI_KEY}\n`);
    stage(dir, "leak.env");
    // An unstaged edit must not hide a secret that is already staged.
    writeFileSync(join(dir, "leak.env"), "TOKEN=clean\n");

    const result = capture(() => run(["scan", "--staged", "--json"], dir));
    expect(result.code).toBe(1);
    const report = JSON.parse(result.out.join("\n"));
    expect(report.leaks).toEqual([{ file: "leak.env", line: 1, kind: "openai-key", key: "TOKEN" }]);
  });

  it("ignores a secret that only exists in the working tree", () => {
    const dir = gitRepo();
    writeFileSync(join(dir, "clean.env"), "TOKEN=clean\n");
    stage(dir, "clean.env");
    writeFileSync(join(dir, "clean.env"), `TOKEN=${FAKE_OPENAI_KEY}\n`);

    const result = capture(() => run(["scan", "--staged", "--json"], dir));
    expect(result.code).toBe(0);
    expect(JSON.parse(result.out.join("\n")).leaks).toEqual([]);
  });

  it("ignores untracked files", () => {
    const dir = gitRepo();
    writeFileSync(join(dir, "untracked.env"), `TOKEN=${FAKE_OPENAI_KEY}\n`);

    const result = capture(() => run(["scan", "--staged", "--json"], dir));
    expect(result.code).toBe(0);
    expect(JSON.parse(result.out.join("\n")).filesScanned).toBe(0);
  });

  it("keeps the skip list and counts only scannable staged files", () => {
    const dir = gitRepo();
    writeFileSync(join(dir, ".env.example"), `TOKEN=${FAKE_OPENAI_KEY}\n`);
    writeFileSync(join(dir, "package-lock.json"), "{}\n");
    writeFileSync(join(dir, "clean.env"), "PORT=1\n");
    stage(dir, ".env.example", "package-lock.json", "clean.env");

    const result = capture(() => run(["scan", "--staged", "--json"], dir));
    expect(result.code).toBe(0);
    const report = JSON.parse(result.out.join("\n"));
    expect(report.filesScanned).toBe(1);
    expect(report.leaks).toEqual([]);
  });

  it("honours --exclude for staged files", () => {
    const dir = gitRepo();
    mkdirSync(join(dir, "fixtures"), { recursive: true });
    writeFileSync(join(dir, "fixtures", "leak.env"), `TOKEN=${FAKE_OPENAI_KEY}\n`);
    writeFileSync(join(dir, "skip.env"), `TOKEN=${FAKE_OPENAI_KEY}\n`);
    stage(dir, "fixtures", "skip.env");

    const result = capture(() => run(["scan", "--staged", "--json", "--exclude", "fixtures"], dir));
    expect(result.code).toBe(1);
    const report = JSON.parse(result.out.join("\n"));
    expect(report.leaks.map((leak: { file: string }) => leak.file)).toEqual(["skip.env"]);
  });

  it("reports staged paths relative to a subdirectory cwd", () => {
    const dir = gitRepo();
    mkdirSync(join(dir, "apps", "api"), { recursive: true });
    writeFileSync(join(dir, "apps", "api", "leak.env"), `TOKEN=${FAKE_OPENAI_KEY}\n`);
    stage(dir, "apps");

    const result = capture(() => run(["scan", "--staged", "--json"], join(dir, "apps", "api")));
    expect(result.code).toBe(1);
    expect(JSON.parse(result.out.join("\n")).leaks[0].file).toBe("leak.env");
  });

  it("skips staged deletions", () => {
    const dir = gitRepo();
    writeFileSync(join(dir, "gone.env"), `TOKEN=${FAKE_OPENAI_KEY}\n`);
    stage(dir, "gone.env");
    execFileSync("git", ["commit", "-q", "-m", "init"], { cwd: dir });
    execFileSync("git", ["rm", "-q", "gone.env"], { cwd: dir });

    const result = capture(() => run(["scan", "--staged", "--json"], dir));
    expect(result.code).toBe(0);
    expect(JSON.parse(result.out.join("\n")).filesScanned).toBe(0);
  });

  it("skips a large staged blob instead of aborting on the git buffer", () => {
    const dir = gitRepo();
    // A binary the scanner would never read, and a scannable name over the
    // size cap: neither may overflow the 64 MiB execFileSync buffer.
    writeFileSync(join(dir, "video.mp4"), Buffer.alloc(6 * 1024 * 1024));
    writeFileSync(join(dir, "huge.json"), `{"a":"${"x".repeat(6 * 1024 * 1024)}"}\n`);
    writeFileSync(join(dir, "leak.env"), `TOKEN=${FAKE_OPENAI_KEY}\n`);
    stage(dir, "video.mp4", "huge.json", "leak.env");

    const result = capture(() => run(["scan", "--staged", "--json"], dir));
    expect(result.code).toBe(1);
    const report = JSON.parse(result.out.join("\n"));
    expect(report.filesScanned).toBe(1);
    expect(report.leaks.map((leak: { file: string }) => leak.file)).toEqual(["leak.env"]);
  });

  it("refuses a positional target", () => {
    const dir = gitRepo();
    const result = capture(() => run(["scan", "--staged", "."], dir));
    expect(result.code).toBe(1);
    expect(result.err.join("\n")).toContain("--staged cannot be combined with a scan target");
  });

  it("reports a directory that is not a git repository", () => {
    const dir = mkdtempSync(join(tmpdir(), "envsentinel-not-git-"));
    const result = capture(() => run(["scan", "--staged"], dir));
    expect(result.code).toBe(1);
    expect(result.err.join("\n")).toContain("not a git repository");
  });
});
