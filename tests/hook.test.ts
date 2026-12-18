import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, statSync, writeFileSync, chmodSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { run } from "../src/cli.js";
import { HOOK_END, HOOK_START, hookPath, hookStatus, installHook, uninstallHook } from "../src/hook.js";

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
  const dir = mkdtempSync(join(tmpdir(), "envsentinel-hook-"));
  execFileSync("git", ["init", "-q", dir]);
  execFileSync("git", ["config", "user.email", "test@example.com"], { cwd: dir });
  execFileSync("git", ["config", "user.name", "Test User"], { cwd: dir });
  execFileSync("git", ["config", "commit.gpgsign", "false"], { cwd: dir });
  return dir;
}

/** Run the installed hook like git would, with a PATH under the test's control. */
function runHook(repo: string, path?: string): { code: number; stderr: string } {
  const bin = mkdtempSync(join(tmpdir(), "envsentinel-hook-bin-"));
  const env = { ...process.env, PATH: path ?? bin };
  try {
    // The absolute shell: PATH must only affect what the hook itself can find.
    execFileSync("/bin/sh", [hookPath(repo)], { cwd: repo, env, encoding: "utf8" });
    return { code: 0, stderr: "" };
  } catch (error) {
    const failure = error as { status?: number; stderr?: string };
    return { code: failure.status ?? 1, stderr: failure.stderr ?? "" };
  }
}

/** A fake executable that records its arguments and exits with `code`. */
function fakeBinary(dir: string, name: string, code: number, record: string): string {
  mkdirSync(dir, { recursive: true });
  const path = join(dir, name);
  writeFileSync(path, `#!/bin/sh\necho "$@" > "${record}"\nexit ${code}\n`);
  chmodSync(path, 0o755);
  return path;
}

describe.skipIf(!gitAvailable)("hook", () => {
  it("finds the hooks directory and refuses outside a repository", () => {
    const repo = gitRepo();
    expect(hookPath(repo)).toBe(join(repo, ".git", "hooks", "pre-commit"));
    const outside = mkdtempSync(join(tmpdir(), "envsentinel-hook-norepo-"));
    expect(() => hookPath(outside)).toThrow(/not a git repository/);
  });

  it("creates an executable hook with a shebang and the managed block", () => {
    const repo = gitRepo();
    expect(hookStatus(repo).installed).toBe(false);
    const result = installHook(repo);
    expect(result.action).toBe("created");
    const content = readFileSync(result.path, "utf8");
    expect(content.startsWith("#!/bin/sh\n")).toBe(true);
    expect(content).toContain(HOOK_START);
    expect(content).toContain(HOOK_END);
    expect(content).toContain("scan --staged");
    expect(statSync(result.path).mode & 0o111).not.toBe(0);
    expect(hookStatus(repo).installed).toBe(true);
  });

  it("is idempotent and replaces the block instead of duplicating it", () => {
    const repo = gitRepo();
    const first = installHook(repo);
    expect(first.action).toBe("created");
    expect(installHook(repo).action).toBe("unchanged");
    const path = hookPath(repo);
    // An outdated block is rewritten in place, keeping one copy.
    writeFileSync(path, readFileSync(path, "utf8").replace("scan --staged", "scan ."));
    expect(installHook(repo).action).toBe("updated");
    const content = readFileSync(path, "utf8");
    expect(content.match(new RegExp(HOOK_START.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "g"))).toHaveLength(1);
    expect(content).toContain("scan --staged");
    expect(content).not.toContain("scan .");
  });

  it("appends to an existing hook without losing its lines, and adds a missing shebang", () => {
    const repo = gitRepo();
    const path = hookPath(repo);
    mkdirSync(join(repo, ".git", "hooks"), { recursive: true });
    writeFileSync(path, "npm test\n");
    installHook(repo);
    const content = readFileSync(path, "utf8");
    expect(content.startsWith("#!/bin/sh\n")).toBe(true);
    expect(content).toContain("npm test");
    expect(content.indexOf("npm test")).toBeLessThan(content.indexOf(HOOK_START));
    expect(statSync(path).mode & 0o111).not.toBe(0);
  });

  it("uninstall removes only the managed block and deletes a hook that held nothing else", () => {
    const repo = gitRepo();
    const path = hookPath(repo);
    mkdirSync(join(repo, ".git", "hooks"), { recursive: true });
    writeFileSync(path, "#!/bin/sh\nnpm test\n");
    installHook(repo);
    const result = uninstallHook(repo);
    expect(result).toMatchObject({ removed: true, deleted: false });
    expect(readFileSync(path, "utf8")).toBe("#!/bin/sh\nnpm test\n");

    writeFileSync(path, "");
    installHook(repo);
    expect(uninstallHook(repo)).toMatchObject({ removed: true, deleted: true });
    expect(existsSync(path)).toBe(false);
    // Nothing left to remove is not an error.
    expect(uninstallHook(repo)).toMatchObject({ removed: false, deleted: false });
  });

  it("honours core.hooksPath", () => {
    const repo = gitRepo();
    execFileSync("git", ["config", "core.hooksPath", ".husky"], { cwd: repo });
    const result = installHook(repo);
    expect(result.path).toBe(join(repo, ".husky", "pre-commit"));
    expect(hookStatus(repo).installed).toBe(true);
  });

  it("prefers a local install, then a global binary, and fails clearly without either", () => {
    const repo = gitRepo();
    installHook(repo);
    const record = join(repo, "record.txt");

    // Neither exists: the hook must fail loudly, not let the commit through.
    const missing = runHook(repo);
    expect(missing.code).toBe(1);
    expect(missing.stderr).toContain("envsentinel: not found");

    // A global binary on PATH is used when there is no local install.
    const globalBin = mkdtempSync(join(tmpdir(), "envsentinel-hook-global-"));
    fakeBinary(globalBin, "envsentinel", 0, record);
    expect(runHook(repo, globalBin).code).toBe(0);
    expect(readFileSync(record, "utf8").trim()).toBe("scan --staged");

    // A local install wins over the global one (the hook normalises any
    // failure to exit 1, so the record tells which binary ran).
    const local = fakeBinary(join(repo, "node_modules", ".bin"), "envsentinel", 7, record);
    expect(runHook(repo, globalBin).code).toBe(1);
    expect(readFileSync(record, "utf8").trim()).toBe("scan --staged");
    expect(local).toBe(join(repo, "node_modules", ".bin", "envsentinel"));
  });

  it("wires install, status, and uninstall into the CLI", () => {
    const repo = gitRepo();
    const install = capture(() => run(["hook", "install"], repo));
    expect(install.code).toBe(0);
    expect(install.out.join("\n")).toMatch(/pre-commit hook installed/);

    const status = capture(() => run(["hook"], repo));
    expect(status.code).toBe(0);
    expect(status.out.join("\n")).toMatch(/pre-commit hook installed/);

    const uninstall = capture(() => run(["hook", "uninstall"], repo));
    expect(uninstall.code).toBe(0);
    expect(uninstall.out.join("\n")).toMatch(/pre-commit hook removed/);

    const unknown = capture(() => run(["hook", "bogus"], repo));
    expect(unknown.code).toBe(1);
    expect(unknown.err.join("\n")).toMatch(/unknown hook command/);
  });
});
