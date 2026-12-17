import { execFileSync } from "node:child_process";
import { realpathSync } from "node:fs";
import { isAbsolute, join, relative, resolve, sep } from "node:path";

/**
 * Read files from the git index instead of the working tree, for
 * `scan --staged` (the pre-commit hook use case). Only regular staged
 * content is returned: deleted and conflicted paths have no stage-0 blob.
 */

export interface StagedFile {
  /** Absolute path in the caller's cwd spelling, used for the reported label. */
  path: string;
  /** Content as recorded in the index, not as it looks on disk now. */
  source: string;
}

/** A big staged file must not fail the scan on execFileSync's small default. */
const MAX_GIT_OUTPUT = 64 * 1024 * 1024;

function git(root: string, args: string[]): string {
  return execFileSync("git", ["-C", root, ...args], {
    encoding: "utf8",
    maxBuffer: MAX_GIT_OUTPUT,
    stdio: ["ignore", "pipe", "pipe"],
  });
}

function hasGit(): boolean {
  try {
    execFileSync("git", ["--version"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
}

/**
 * Working-tree files that differ from `ref` (`ACMR`: added, copied, modified,
 * renamed - deleted paths have nothing left to scan), for `scan --since`.
 * Committed, staged, and unstaged changes are all included; untracked files
 * are not, exactly like `git diff`. Throws a readable error when git is
 * missing, the directory is not a repository, or the ref is unknown.
 */
export function changedScanFiles(cwd: string, ref: string): string[] {
  const base = resolve(cwd);
  if (!hasGit()) throw new Error("git is required for --since");
  let root: string;
  try {
    root = git(base, ["rev-parse", "--show-toplevel"]).trim();
  } catch {
    throw new Error(`not a git repository: ${base}`);
  }
  // The ref reaches git as an argument of its own; a value that starts with
  // "-" would be read as an option (e.g. --cached) instead of a revision.
  if (ref.startsWith("-") || ref === "") throw new Error(`unknown git ref: ${ref}`);
  try {
    git(root, ["rev-parse", "--verify", "--quiet", `${ref}^{commit}`]);
  } catch {
    throw new Error(`unknown git ref: ${ref}`);
  }
  return git(root, ["diff", "--name-only", "--diff-filter=ACMR", "-z", ref])
    .split("\0")
    .filter(Boolean)
    .map((path) => join(root, path));
}

/**
 * Every file staged for the next commit (`ACMR`: added, copied, modified,
 * renamed - deleted paths have nothing left to scan), with its index content.
 * Throws a readable error when git is missing or the directory is not a repo.
 */
export function stagedScanFiles(cwd: string): StagedFile[] {
  const base = resolve(cwd);
  if (!hasGit()) throw new Error("git is required for --staged");
  let root: string;
  let prefix: string;
  try {
    root = git(base, ["rev-parse", "--show-toplevel"]).trim();
    // The cwd inside the repository ("", or "sub/dir/"): reporting stays
    // relative to it even when git canonicalises a symlinked root.
    prefix = git(base, ["rev-parse", "--show-prefix"]).trim();
  } catch {
    throw new Error(`not a git repository: ${base}`);
  }
  const from = join(root, prefix);
  const paths = git(root, ["diff", "--cached", "--name-only", "--diff-filter=ACMR", "-z"])
    .split("\0")
    .filter(Boolean);
  // Resolve the staged content through the index entry's blob id instead of
  // `git show :path`, so a path containing ":" or starting with "-" is safe.
  const blobs = new Map<string, string>();
  for (const record of git(root, ["ls-files", "--stage", "-z"]).split("\0")) {
    if (!record) continue;
    const tab = record.indexOf("\t");
    if (tab < 0) continue;
    const [mode, hash, stage] = record.slice(0, tab).split(" ");
    if (stage !== "0" || mode === "160000") continue; // skip submodules
    blobs.set(record.slice(tab + 1), hash);
  }
  const files: StagedFile[] = [];
  for (const path of paths) {
    const hash = blobs.get(path);
    if (hash === undefined) continue;
    files.push({
      path: join(base, relative(from, join(root, path))),
      source: git(root, ["cat-file", "blob", hash]),
    });
  }
  return files;
}

export interface GitFileState {
  /** Whether the index tracks the path. */
  tracked: boolean;
  /** Whether an ignore rule matches the path. */
  ignored: boolean;
}

/**
 * Tracked/ignored state of one path, for `doctor`. undefined when git is not
 * installed, the directory is not a work tree, or the file lives outside it,
 * so a caller can report "not a git repository" instead of guessing.
 */
export function gitFileState(cwd: string, file: string): GitFileState | undefined {
  // git canonicalises a symlinked working directory in --show-toplevel, so a
  // non-canonical cwd would make every path look like it leaves the repo.
  let base = resolve(cwd);
  try {
    base = realpathSync(base);
  } catch {
    // Keep the resolved spelling when the directory cannot be canonicalised.
  }
  if (!hasGit()) return undefined;
  let root: string;
  try {
    if (git(base, ["rev-parse", "--is-inside-work-tree"]).trim() !== "true") return undefined;
    root = git(base, ["rev-parse", "--show-toplevel"]).trim();
  } catch {
    return undefined;
  }
  // Git paths are forward-slash even on Windows, and a path outside the
  // repository has no index entry or ignore rule to consult.
  const rel = relative(root, resolve(base, file)).split(sep).join("/");
  // A path outside the repository has no index entry or ignore rule to
  // consult; a name that only starts with dots is inside.
  if (!rel || rel === ".." || rel.startsWith("../") || isAbsolute(rel)) return undefined;
  const succeeds = (args: string[]): boolean => {
    try {
      git(root, args);
      return true;
    } catch {
      return false;
    }
  };
  return {
    // ":(literal)" disables pathspec globbing, so a file named "a*b.env" is
    // matched exactly instead of as a pattern. check-ignore takes pathnames,
    // not pathspecs, so it already reads the argument literally.
    tracked: succeeds(["ls-files", "--error-unmatch", "--", `:(literal)${rel}`]),
    // --no-index checks the ignore rules themselves: by default a tracked
    // path is never reported as ignored, which would hide a rule that only
    // starts applying after `git rm --cached`.
    ignored: succeeds(["check-ignore", "-q", "--no-index", "--", rel]),
  };
}
