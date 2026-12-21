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
  const dir = mkdtempSync(join(tmpdir(), "envsentinel-since-"));
  execFileSync("git", ["init", "-q", dir]);
  execFileSync("git", ["config", "user.email", "test@example.com"], { cwd: dir });
  execFileSync("git", ["config", "user.name", "Test User"], { cwd: dir });
  execFileSync("git", ["config", "commit.gpgsign", "false"], { cwd: dir });
  return dir;
}

function commit(dir: string, message = "commit"): void {
  execFileSync("git", ["add", "-A"], { cwd: dir });
  execFileSync("git", ["commit", "-q", "-m", message], { cwd: dir });
}

describe.skipIf(!gitAvailable)("scan --since", () => {
  it("scans only the files that differ from the ref", () => {
    const dir = gitRepo();
    writeFileSync(join(dir, "unchanged.env"), `TOKEN=${FAKE_OPENAI_KEY}\n`);
    writeFileSync(join(dir, "changed.env"), "TOKEN=clean\n");
    commit(dir, "init");
    // Unstaged and staged changes are both part of the diff against HEAD.
    writeFileSync(join(dir, "changed.env"), `TOKEN=${FAKE_OPENAI_KEY}\n`);
    writeFileSync(join(dir, "staged.env"), `TOKEN=${FAKE_OPENAI_KEY}\n`);
    execFileSync("git", ["add", "staged.env"], { cwd: dir });

    const result = capture(() => run(["scan", "--since", "HEAD", "--json"], dir));
    expect(result.code).toBe(1);
    const report = JSON.parse(result.out.join("\n"));
    expect(report.filesScanned).toBe(2);
    expect(report.leaks.map((leak: { file: string }) => leak.file).sort()).toEqual([
      "changed.env",
      "staged.env",
    ]);
  });

  it("includes commits made after an older ref", () => {
    const dir = gitRepo();
    writeFileSync(join(dir, "app.env"), "TOKEN=clean\n");
    commit(dir, "one");
    writeFileSync(join(dir, "app.env"), `TOKEN=${FAKE_OPENAI_KEY}\n`);
    commit(dir, "two");

    const result = capture(() => run(["scan", "--since", "HEAD~1", "--json"], dir));
    expect(result.code).toBe(1);
    expect(JSON.parse(result.out.join("\n")).leaks[0].file).toBe("app.env");
  });

  it("ignores untracked files", () => {
    const dir = gitRepo();
    writeFileSync(join(dir, "base.env"), "PORT=1\n");
    commit(dir, "init");
    writeFileSync(join(dir, "untracked.env"), `TOKEN=${FAKE_OPENAI_KEY}\n`);

    const result = capture(() => run(["scan", "--since", "HEAD", "--json"], dir));
    expect(result.code).toBe(0);
    expect(JSON.parse(result.out.join("\n")).filesScanned).toBe(0);
  });

  it("applies the built-in skip list", () => {
    const dir = gitRepo();
    mkdirSync(join(dir, "dist"), { recursive: true });
    writeFileSync(join(dir, "dist", "bundle.env"), "TOKEN=clean\n");
    commit(dir, "init");
    writeFileSync(join(dir, "dist", "bundle.env"), `TOKEN=${FAKE_OPENAI_KEY}\n`);

    const result = capture(() => run(["scan", "--since", "HEAD", "--json"], dir));
    expect(result.code).toBe(0);
    expect(JSON.parse(result.out.join("\n")).filesScanned).toBe(0);
  });

  it("skips deleted files", () => {
    const dir = gitRepo();
    writeFileSync(join(dir, "gone.env"), `TOKEN=${FAKE_OPENAI_KEY}\n`);
    commit(dir, "init");
    rmSync(join(dir, "gone.env"));

    const result = capture(() => run(["scan", "--since", "HEAD", "--json"], dir));
    expect(result.code).toBe(0);
    expect(JSON.parse(result.out.join("\n")).filesScanned).toBe(0);
  });

  it("does not follow a changed symlink out of the repository", () => {
    const dir = gitRepo();
    writeFileSync(join(dir, "base.env"), "PORT=1\n");
    commit(dir, "init");
    const outside = mkdtempSync(join(tmpdir(), "envsentinel-outside-"));
    writeFileSync(join(outside, "secret.env"), `OUTSIDE=${FAKE_OPENAI_KEY}\n`);
    symlinkSync(join(outside, "secret.env"), join(dir, "link.env"));
    execFileSync("git", ["add", "link.env"], { cwd: dir });

    const result = capture(() => run(["scan", "--since", "HEAD", "--json"], dir));
    expect(result.code).toBe(0);
    expect(JSON.parse(result.out.join("\n")).filesScanned).toBe(0);
  });

  it("reports paths relative to a subdirectory cwd", () => {
    const dir = gitRepo();
    mkdirSync(join(dir, "apps", "api"), { recursive: true });
    writeFileSync(join(dir, "apps", "api", "leak.env"), "TOKEN=clean\n");
    commit(dir, "init");
    writeFileSync(join(dir, "apps", "api", "leak.env"), `TOKEN=${FAKE_OPENAI_KEY}\n`);

    const result = capture(() => run(["scan", "--since", "HEAD", "--json"], join(dir, "apps", "api")));
    expect(result.code).toBe(1);
    expect(JSON.parse(result.out.join("\n")).leaks[0].file).toBe("leak.env");
  });

  it("scans a working-tree typechange from a symlink to a regular file", () => {
    const dir = gitRepo();
    writeFileSync(join(dir, "clean.env"), "TOKEN=clean\n");
    symlinkSync("clean.env", join(dir, "leak.env"));
    commit(dir, "init");
    rmSync(join(dir, "leak.env"));
    writeFileSync(join(dir, "leak.env"), `TOKEN=${FAKE_OPENAI_KEY}\n`);

    const result = capture(() => run(["scan", "--since", "HEAD", "--json"], dir));
    expect(result.code).toBe(1);
    expect(
      JSON.parse(result.out.join("\n")).leaks.map((leak: { file: string }) => leak.file),
    ).toEqual(["leak.env"]);
  });

  it("applies .envsentinelignore and --exclude from a symlinked cwd", () => {
    const parent = mkdtempSync(join(tmpdir(), "envsentinel-since-link-"));
    const repo = join(parent, "repo");
    mkdirSync(join(repo, "fixtures"), { recursive: true });
    execFileSync("git", ["init", "-q", repo]);
    execFileSync("git", ["config", "user.email", "test@example.com"], { cwd: repo });
    execFileSync("git", ["config", "user.name", "Test User"], { cwd: repo });
    execFileSync("git", ["config", "commit.gpgsign", "false"], { cwd: repo });
    writeFileSync(join(repo, "fixtures", "leak.env"), "TOKEN=clean\n");
    commit(repo, "init");
    writeFileSync(join(repo, "fixtures", "leak.env"), `TOKEN=${FAKE_OPENAI_KEY}\n`);
    writeFileSync(join(repo, ".envsentinelignore"), "fixtures\n");
    // Git reports canonical paths; a scan started from the link spelling has to
    // compare them with the exclude / ignore paths resolved from that spelling.
    const link = join(parent, "link");
    symlinkSync(repo, link, "dir");

    const ignored = capture(() => run(["scan", "--since", "HEAD", "--json"], link));
    expect(ignored.code).toBe(0);
    expect(JSON.parse(ignored.out.join("\n")).leaks).toEqual([]);

    const excluded = capture(() =>
      run(["scan", "--since", "HEAD", "--json", "--exclude", "fixtures"], link),
    );
    expect(excluded.code).toBe(0);
    expect(JSON.parse(excluded.out.join("\n")).leaks).toEqual([]);
  });

  it("honours --exclude", () => {
    const dir = gitRepo();
    mkdirSync(join(dir, "fixtures"), { recursive: true });
    writeFileSync(join(dir, "fixtures", "leak.env"), "TOKEN=clean\n");
    writeFileSync(join(dir, "real.env"), "TOKEN=clean\n");
    commit(dir, "init");
    writeFileSync(join(dir, "fixtures", "leak.env"), `TOKEN=${FAKE_OPENAI_KEY}\n`);
    writeFileSync(join(dir, "real.env"), `TOKEN=${FAKE_OPENAI_KEY}\n`);

    const result = capture(() => run(["scan", "--since", "HEAD", "--json", "--exclude", "fixtures"], dir));
    expect(result.code).toBe(1);
    expect(JSON.parse(result.out.join("\n")).leaks.map((leak: { file: string }) => leak.file)).toEqual([
      "real.env",
    ]);
  });

  it("rejects an unknown ref, including one that looks like an option", () => {
    const dir = gitRepo();
    writeFileSync(join(dir, "a.env"), "A=1\n");
    commit(dir, "init");

    const unknown = capture(() => run(["scan", "--since", "no-such-ref"], dir));
    expect(unknown.code).toBe(1);
    expect(unknown.err.join("\n")).toContain("unknown git ref: no-such-ref");

    const option = capture(() => run(["scan", "--since=--cached"], dir));
    expect(option.code).toBe(1);
    expect(option.err.join("\n")).toContain("unknown git ref: --cached");
  });

  it("reports a directory that is not a git repository", () => {
    const dir = mkdtempSync(join(tmpdir(), "envsentinel-not-git-"));
    const result = capture(() => run(["scan", "--since", "HEAD"], dir));
    expect(result.code).toBe(1);
    expect(result.err.join("\n")).toContain("not a git repository");
  });

  it("cannot be combined with --staged or a scan target", () => {
    const dir = gitRepo();
    const both = capture(() => run(["scan", "--staged", "--since", "HEAD"], dir));
    expect(both.code).toBe(1);
    expect(both.err.join("\n")).toContain("choose one of --staged or --since");

    const target = capture(() => run(["scan", "--since", "HEAD", "."], dir));
    expect(target.code).toBe(1);
    expect(target.err.join("\n")).toContain("--since cannot be combined with a scan target");
  });
});
