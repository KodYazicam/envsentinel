import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

/**
 * Managed pre-commit hook: install the staged secret scan without hand-editing
 * .git/hooks. The block is delimited by markers, so install is idempotent and
 * uninstall removes exactly what was added - an existing hook keeps its lines.
 */

export const HOOK_START = "# >>> envsentinel pre-commit >>>";
export const HOOK_END = "# <<< envsentinel pre-commit <<<";

/** What the hook runs: a local install first (node_modules/.bin is not on PATH in a hook), then a global binary. */
function hookBlock(): string {
  return [
    HOOK_START,
    "# Managed by `envsentinel hook install` - remove with `envsentinel hook uninstall`.",
    "# Fails the commit when staged content contains a leaked secret.",
    'root="$(git rev-parse --show-toplevel 2>/dev/null || pwd)"',
    'if [ -x "$root/node_modules/.bin/envsentinel" ]; then',
    '  "$root/node_modules/.bin/envsentinel" scan --staged || exit 1',
    "elif command -v envsentinel >/dev/null 2>&1; then",
    "  envsentinel scan --staged || exit 1",
    "else",
    '  echo "envsentinel: not found - install it or run \'envsentinel hook uninstall\'" >&2',
    "  exit 1",
    "fi",
    HOOK_END,
  ].join("\n");
}

/** `<hooks>/pre-commit`, the path git actually runs (core.hooksPath included). Throws outside a repository. */
export function hookPath(cwd: string): string {
  const base = resolve(cwd);
  let hooks: string;
  try {
    hooks = execFileSync("git", ["-C", base, "rev-parse", "--git-path", "hooks"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    }).trim();
  } catch {
    throw new Error(`not a git repository: ${base}`);
  }
  return join(resolve(base, hooks), "pre-commit");
}

/** Line range of the managed block, markers included. */
function blockRange(lines: string[]): { start: number; end: number } | undefined {
  const start = lines.findIndex((line) => line.trim() === HOOK_START);
  if (start < 0) return undefined;
  const end = lines.findIndex((line, index) => index > start && line.trim() === HOOK_END);
  // An unterminated block (a hand-edited hook) is still ours: replace to EOF.
  return { start, end: end < 0 ? lines.length - 1 : end };
}

/** Replace the managed block in `text`, or append one (adding a shebang when the file has none). */
function withBlock(text: string, block: string): string {
  const lines = text.split("\n");
  const range = blockRange(lines);
  if (range) {
    lines.splice(range.start, range.end - range.start + 1, ...block.split("\n"));
    return lines.join("\n");
  }
  let base = text;
  if (base !== "" && !base.endsWith("\n")) base += "\n";
  if (!base.startsWith("#!")) base = `#!/bin/sh\n${base}`;
  const separator = base === "" || base === "#!/bin/sh\n" ? "" : "\n";
  return `${base}${separator}${block}\n`;
}

export interface HookStatus {
  path: string;
  installed: boolean;
}

export function hookStatus(cwd: string): HookStatus {
  const path = hookPath(cwd);
  if (!existsSync(path)) return { path, installed: false };
  return { path, installed: blockRange(readFileSync(path, "utf8").split("\n")) !== undefined };
}

export interface HookInstallResult {
  path: string;
  action: "created" | "updated" | "unchanged";
}

export function installHook(cwd: string): HookInstallResult {
  const path = hookPath(cwd);
  mkdirSync(dirname(path), { recursive: true });
  const block = hookBlock();
  let action: HookInstallResult["action"];
  if (!existsSync(path)) {
    writeFileSync(path, `#!/bin/sh\n${block}\n`);
    action = "created";
  } else {
    const before = readFileSync(path, "utf8");
    const after = withBlock(before, block);
    action = after === before ? "unchanged" : "updated";
    if (after !== before) writeFileSync(path, after);
  }
  // git silently skips a hook that is not executable.
  chmodSync(path, statSync(path).mode | 0o111);
  return { path, action };
}

export interface HookUninstallResult {
  path: string;
  /** Whether the managed block was found and removed. */
  removed: boolean;
  /** Whether the whole hook file was deleted (it held nothing else). */
  deleted: boolean;
}

export function uninstallHook(cwd: string): HookUninstallResult {
  const path = hookPath(cwd);
  if (!existsSync(path)) return { path, removed: false, deleted: false };
  const before = readFileSync(path, "utf8");
  const lines = before.split("\n");
  const range = blockRange(lines);
  if (!range) return { path, removed: false, deleted: false };
  lines.splice(range.start, range.end - range.start + 1);
  // Drop the blank separator line an appended block left behind.
  while (lines.length > 1 && lines[lines.length - 1] === "" && lines[lines.length - 2] === "") lines.pop();
  const rest = lines.join("\n");
  if (rest.trim() === "" || rest.trim() === "#!/bin/sh") {
    rmSync(path);
    return { path, removed: true, deleted: true };
  }
  writeFileSync(path, rest);
  return { path, removed: true, deleted: false };
}
