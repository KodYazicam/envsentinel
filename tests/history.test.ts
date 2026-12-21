import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import { run } from "../src/cli.js";
import { parseBatchOutput, parseRawDiff } from "../src/git.js";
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
  const dir = mkdtempSync(join(tmpdir(), "envsentinel-history-"));
  execFileSync("git", ["init", "-q", dir]);
  execFileSync("git", ["config", "user.email", "test@example.com"], { cwd: dir });
  execFileSync("git", ["config", "user.name", "Test User"], { cwd: dir });
  execFileSync("git", ["config", "commit.gpgsign", "false"], { cwd: dir });
  return dir;
}

function commit(dir: string, message = "commit"): string {
  execFileSync("git", ["add", "-A"], { cwd: dir });
  execFileSync("git", ["commit", "-q", "-m", message], { cwd: dir });
  return execFileSync("git", ["rev-parse", "HEAD"], { cwd: dir, encoding: "utf8" }).trim();
}

function write(dir: string, name: string, content: string): void {
  mkdirSync(dirname(join(dir, name)), { recursive: true });
  writeFileSync(join(dir, name), content);
}

describe.skipIf(!gitAvailable)("scan --history", () => {
  it("applies the built-in skip list", () => {
    const dir = gitRepo();
    write(dir, "node_modules/dep/leak.env", `TOKEN=${FAKE_OPENAI_KEY}\n`);
    commit(dir, "leak in node_modules");

    const result = capture(() => run(["scan", "--history", "--json"], dir));
    expect(result.code).toBe(0);
    expect(JSON.parse(result.out.join("\n")).leaks).toEqual([]);
  });

  it("finds a secret that was committed and then deleted", () => {
    const dir = gitRepo();
    write(dir, "leak.env", `TOKEN=${FAKE_OPENAI_KEY}\n`);
    const sha = commit(dir, "add the leak");
    rmSync(join(dir, "leak.env"));
    commit(dir, "remove the leak");

    const result = capture(() => run(["scan", "--history", "--json"], dir));
    expect(result.code).toBe(1);
    const report = JSON.parse(result.out.join("\n"));
    expect(report.ok).toBe(false);
    expect(report.leaks).toEqual([
      { file: "leak.env", line: 1, kind: "openai-key", key: "TOKEN", commit: sha },
    ]);
  });

  it("attributes a finding to the oldest scanned commit that contains it", () => {
    const dir = gitRepo();
    write(dir, "app.env", `TOKEN=${FAKE_OPENAI_KEY}\n`);
    const first = commit(dir, "one");
    write(dir, "app.env", `TOKEN=${FAKE_OPENAI_KEY}\nPORT=3000\n`);
    commit(dir, "two");

    const result = capture(() => run(["scan", "--history", "--json"], dir));
    expect(result.code).toBe(1);
    const report = JSON.parse(result.out.join("\n"));
    // One finding per file, kind, and line content, not one per revision.
    expect(report.leaks).toHaveLength(1);
    expect(report.leaks[0].commit).toBe(first);
  });

  it("walks only --depth commits, oldest first", () => {
    const dir = gitRepo();
    write(dir, "leak.env", `TOKEN=${FAKE_OPENAI_KEY}\n`);
    commit(dir, "one");
    write(dir, "other.env", "A=1\n");
    commit(dir, "two");
    write(dir, "third.env", "B=2\n");
    commit(dir, "three");

    const shallow = capture(() => run(["scan", "--history", "--depth", "2", "--json"], dir));
    expect(shallow.code).toBe(0);
    expect(JSON.parse(shallow.out.join("\n")).leaks).toEqual([]);

    const all = capture(() => run(["scan", "--history", "--depth", "all", "--json"], dir));
    expect(all.code).toBe(1);
    expect(JSON.parse(all.out.join("\n")).leaks[0].file).toBe("leak.env");
  });

  it("keeps the skip list, --exclude, and .envsentinelignore", () => {
    const dir = gitRepo();
    write(dir, ".env.example", `TOKEN=${FAKE_OPENAI_KEY}\n`);
    write(dir, "package-lock.json", `{"token":"${FAKE_OPENAI_KEY}"}\n`);
    write(dir, "fixtures/leak.env", `TOKEN=${FAKE_OPENAI_KEY}\n`);
    write(dir, "ignored.env", `TOKEN=${FAKE_OPENAI_KEY}\n`);
    write(dir, "kept.env", `TOKEN=${FAKE_OPENAI_KEY}\n`);
    write(dir, "notes.md", `TOKEN=${FAKE_OPENAI_KEY}\n`);
    write(dir, "banner.png", `TOKEN=${FAKE_OPENAI_KEY}\n`);
    write(dir, ".envsentinelignore", "ignored.env\n");
    commit(dir);

    const result = capture(() =>
      run(["scan", "--history", "--json", "--exclude", "fixtures"], dir),
    );
    expect(result.code).toBe(1);
    const files = JSON.parse(result.out.join("\n")).leaks.map(
      (leak: { file: string }) => leak.file,
    );
    expect(files.sort()).toEqual(["kept.env", "notes.md"]);
  });

  it("labels paths relative to a subdirectory cwd", () => {
    const dir = gitRepo();
    write(dir, "apps/api/leak.env", `TOKEN=${FAKE_OPENAI_KEY}\n`);
    commit(dir);

    const result = capture(() => run(["scan", "--history", "--json"], join(dir, "apps", "api")));
    expect(result.code).toBe(1);
    expect(JSON.parse(result.out.join("\n")).leaks[0].file).toBe("leak.env");
  });

  it("finds a secret merged from a side branch", () => {
    const dir = gitRepo();
    write(dir, "main.env", "A=1\n");
    commit(dir, "init");
    const base = execFileSync("git", ["rev-parse", "--abbrev-ref", "HEAD"], {
      cwd: dir,
      encoding: "utf8",
    }).trim();
    execFileSync("git", ["checkout", "-q", "-b", "side"], { cwd: dir });
    write(dir, "side.env", `TOKEN=${FAKE_OPENAI_KEY}\n`);
    commit(dir, "side");
    execFileSync("git", ["checkout", "-q", base], { cwd: dir });
    write(dir, "main.env", "A=2\n");
    commit(dir, "main");
    execFileSync("git", ["merge", "-q", "--no-edit", "side"], { cwd: dir });

    const result = capture(() => run(["scan", "--history", "--json"], dir));
    expect(result.code).toBe(1);
    const leaks = JSON.parse(result.out.join("\n")).leaks;
    expect(leaks.map((leak: { file: string }) => leak.file)).toEqual(["side.env"]);
  });

  it("supports baselines: accepted history fails only when new", () => {
    const dir = gitRepo();
    write(dir, "leak.env", `TOKEN=${FAKE_OPENAI_KEY}\n`);
    commit(dir);

    const written = capture(() =>
      run(["scan", "--history", "--write-baseline", ".envsentinel-baseline.json"], dir),
    );
    expect(written.code).toBe(0);

    const accepted = capture(() =>
      run(["scan", "--history", "--baseline", ".envsentinel-baseline.json", "--json"], dir),
    );
    expect(accepted.code).toBe(0);
    const report = JSON.parse(accepted.out.join("\n"));
    expect(report.leaks).toEqual([]);
    expect(report.baselined).toBe(1);
  });

  it("prints a short commit in the human and --github reports", () => {
    const dir = gitRepo();
    write(dir, "leak.env", `TOKEN=${FAKE_OPENAI_KEY}\n`);
    const sha = commit(dir);
    const short = sha.slice(0, 7);

    const human = capture(() => run(["scan", "--history"], dir));
    expect(human.code).toBe(1);
    expect(human.err.join("\n")).toContain(`secret  leak.env:1  openai-key  (TOKEN)  @${short}`);

    const annotations = capture(() => run(["scan", "--history", "--github"], dir));
    expect(annotations.code).toBe(1);
    expect(annotations.out.join("\n")).toContain(
      `::error file=leak.env,line=1,title=envsentinel::openai-key (TOKEN) at ${short}`,
    );
  });

  it("puts the commit in the SARIF message", () => {
    const dir = gitRepo();
    write(dir, "leak.env", `TOKEN=${FAKE_OPENAI_KEY}\n`);
    const sha = commit(dir);

    const result = capture(() => run(["scan", "--history", "--sarif"], dir));
    expect(result.code).toBe(1);
    const log = JSON.parse(result.out.join("\n"));
    expect(log.runs[0].results[0].message.text).toContain(`(commit ${sha.slice(0, 7)})`);
    expect(log.runs[0].results[0].locations[0].physicalLocation.artifactLocation.uri).toBe(
      "leak.env",
    );
  });

  it("scans with the entropy heuristic too", () => {
    const dir = gitRepo();
    const random = ["Qm9w", "3xkPz", "8vTnL", "2rWcY", "7hJdF", "5sGaU"].join("");
    write(dir, "config.env", `API_TOKEN=${random}\n`);
    const sha = commit(dir);

    const result = capture(() => run(["scan", "--history", "--entropy", "--json"], dir));
    expect(result.code).toBe(1);
    const leak = JSON.parse(result.out.join("\n")).leaks[0];
    expect(leak.kind).toBe("high-entropy-string");
    expect(leak.commit).toBe(sha);
  });

  it("reports both paths of a renamed secret", () => {
    const dir = gitRepo();
    write(dir, "old.env", `TOKEN=${FAKE_OPENAI_KEY}\n`);
    commit(dir, "add");
    execFileSync("git", ["mv", "old.env", "new.env"], { cwd: dir });
    commit(dir, "rename");

    const result = capture(() => run(["scan", "--history", "--json"], dir));
    expect(result.code).toBe(1);
    const files = JSON.parse(result.out.join("\n")).leaks.map(
      (leak: { file: string }) => leak.file,
    );
    expect(files.sort()).toEqual(["new.env", "old.env"]);
  });

  it("has an empty history in a repository without commits", () => {
    const dir = gitRepo();
    const result = capture(() => run(["scan", "--history", "--json"], dir));
    expect(result.code).toBe(0);
    const report = JSON.parse(result.out.join("\n"));
    expect(report.filesScanned).toBe(0);
    expect(report.leaks).toEqual([]);
  });

  it("reports a directory that is not a git repository", () => {
    const dir = mkdtempSync(join(tmpdir(), "envsentinel-not-git-"));
    const result = capture(() => run(["scan", "--history"], dir));
    expect(result.code).toBe(1);
    expect(result.err.join("\n")).toContain("not a git repository");
  });

  it("validates --depth and its combinations", () => {
    const dir = gitRepo();
    write(dir, "a.env", "A=1\n");
    commit(dir);

    const noHistory = capture(() => run(["scan", "--depth", "2"], dir));
    expect(noHistory.err.join("\n")).toContain("--depth requires --history");

    for (const bad of ["0", "-1", "abc", "99999999999999999999"]) {
      const invalid = capture(() => run(["scan", "--history", `--depth=${bad}`], dir));
      expect(invalid.code).toBe(1);
      expect(invalid.err.join("\n")).toContain("invalid --depth");
    }

    const target = capture(() => run(["scan", "--history", "."], dir));
    expect(target.err.join("\n")).toContain("--history cannot be combined with a scan target");

    const staged = capture(() => run(["scan", "--history", "--staged"], dir));
    expect(staged.err.join("\n")).toContain("choose one of --staged or --history");

    const since = capture(() => run(["scan", "--history", "--since", "HEAD"], dir));
    expect(since.err.join("\n")).toContain("choose one of --since or --history");
  });
});

describe("history git plumbing", () => {
  it("parses added, modified, deleted, and renamed raw diff records", () => {
    const header = (sha: string, status: string): string =>
      `:000000 100644 ${"0".repeat(40)} ${sha} ${status}`;
    const output = [
      `${header("a".repeat(40), "A")}\0added.env\0`,
      `${header("b".repeat(40), "M")}\0modified.env\0`,
      `${header("0".repeat(40), "D")}\0gone.env\0`,
      `${header("c".repeat(40), "R100")}\0old.env\0new.env\0`,
      `${header("d".repeat(40), "T")}\0type.env\0`,
      "",
    ].join("");
    expect(parseRawDiff(output)).toEqual([
      { path: "added.env", sha: "a".repeat(40) },
      { path: "modified.env", sha: "b".repeat(40) },
      { path: "new.env", sha: "c".repeat(40) },
      { path: "type.env", sha: "d".repeat(40) },
    ]);
  });

  it("parses batch output by byte size, including multibyte content", () => {
    const one = "A=ılık\n"; // two-byte characters: size is bytes, not code units
    const two = "B=2\n";
    const output = Buffer.concat([
      Buffer.from(`${"1".repeat(40)} blob ${Buffer.byteLength(one)}\n${one}\n`),
      Buffer.from(`${"2".repeat(40)} blob ${Buffer.byteLength(two)}\n${two}\n`),
      Buffer.from(`${"3".repeat(40)} missing\n`),
    ]);
    const parsed = parseBatchOutput(output);
    expect(parsed.get("1".repeat(40))).toBe(one);
    expect(parsed.get("2".repeat(40))).toBe(two);
    expect(parsed.has("3".repeat(40))).toBe(false);
  });

  it("skips the payload of a non-blob record", () => {
    const message = "commit message\n\nsecond line\n";
    const blob = "A=1\n";
    const output = Buffer.concat([
      Buffer.from(`${"4".repeat(40)} commit ${Buffer.byteLength(message)}\n${message}\n`),
      Buffer.from(`${"5".repeat(40)} blob ${Buffer.byteLength(blob)}\n${blob}\n`),
    ]);
    const parsed = parseBatchOutput(output);
    expect(parsed.get("5".repeat(40))).toBe(blob);
    expect(parsed.has("4".repeat(40))).toBe(false);
  });
});
