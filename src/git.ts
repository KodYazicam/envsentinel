import { execFileSync } from "node:child_process";
import { realpathSync } from "node:fs";
import { basename, isAbsolute, join, relative, resolve, sep } from "node:path";
import { isScannableFile, shouldSkipScanPath } from "./scan.js";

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

/** A single staged blob larger than this is skipped, as in --history. */
const MAX_STAGED_BLOB = 5 * 1024 * 1024;

/**
 * Whether a path reported by git (relative to the repository root) is one the
 * scanner would read from the caller's cwd: a scannable name, and no directory
 * below the cwd that the built-in skip list prunes.
 */
function scannableFrom(from: string, root: string, path: string): boolean {
  return isScannableFile(basename(path)) && !shouldSkipScanPath(relative(from, join(root, path)));
}

function git(root: string, args: string[], input?: string): string {
  const base = { encoding: "utf8" as const, maxBuffer: MAX_GIT_OUTPUT };
  return input === undefined
    ? execFileSync("git", ["-C", root, ...args], { ...base, stdio: ["ignore", "pipe", "pipe"] })
    : // With input, stdin must stay a pipe: an explicit stdio[0] wins over input.
      execFileSync("git", ["-C", root, ...args], { ...base, input });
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
 * Working-tree files that differ from `ref` (`ACMRT`: added, copied,
 * modified, renamed, typechanged - deleted paths have nothing left to scan),
 * for `scan --since`. Committed, staged, and unstaged changes are all
 * included; untracked files are not, exactly like `git diff`. Throws a
 * readable error when git is missing, the directory is not a repository, or
 * the ref is unknown.
 */
export function changedScanFiles(cwd: string, ref: string): string[] {
  const base = resolve(cwd);
  if (!hasGit()) throw new Error("git is required for --since");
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
  // The ref reaches git as an argument of its own; a value that starts with
  // "-" would be read as an option (e.g. --cached) instead of a revision.
  if (ref.startsWith("-") || ref === "") throw new Error(`unknown git ref: ${ref}`);
  try {
    git(root, ["rev-parse", "--verify", "--quiet", `${ref}^{commit}`]);
  } catch {
    throw new Error(`unknown git ref: ${ref}`);
  }
  const from = join(root, prefix);
  // A typechange (T) is kept too: a symlink replaced by a regular file adds
  // content, and the staged/index blob is what the filter would otherwise drop.
  return git(root, ["diff", "--name-only", "--diff-filter=ACMRT", "-z", ref])
    .split("\0")
    .filter(Boolean)
    .filter((path) => scannableFrom(from, root, path))
    // Stay in the caller's spelling: a symlinked cwd would otherwise report
    // git's canonical paths, and --exclude / .envsentinelignore (resolved from
    // the cwd) would no longer match.
    .map((path) => join(base, relative(from, join(root, path))));
}

/**
 * Every file staged for the next commit (`ACMRT`: added, copied, modified,
 * renamed, typechanged - deleted paths have nothing left to scan), with its
 * index content. Throws a readable error when git is missing or the directory
 * is not a repo.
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
  const paths = git(root, ["diff", "--cached", "--name-only", "--diff-filter=ACMRT", "-z"])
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
  // Only read what the scanner would use: a huge staged binary (a video, a
  // database dump) must not abort the pre-commit hook with ENOBUFS, and a
  // blob too large to hold a credential is skipped like --history does.
  const scannable = paths.filter((path) => {
    const hash = blobs.get(path);
    return hash !== undefined && scannableFrom(from, root, path);
  });
  const sizes = new Map<string, number>();
  if (scannable.length > 0) {
    const hashes = [...new Set(scannable.map((path) => blobs.get(path) as string))];
    const checked = git(root, ["cat-file", "--batch-check"], `${hashes.join("\n")}\n`);
    for (const line of checked.split("\n")) {
      const [sha, type, size] = line.split(" ");
      if (type === "blob" && sha !== undefined && size !== undefined) sizes.set(sha, Number(size));
    }
  }
  for (const path of scannable) {
    const hash = blobs.get(path) as string;
    const size = sizes.get(hash);
    if (size === undefined || size > MAX_STAGED_BLOB) continue;
    files.push({
      path: join(base, relative(from, join(root, path))),
      source: git(root, ["cat-file", "blob", hash]),
    });
  }
  return files;
}

export interface HistoryFile {
  /** Absolute path in the caller's cwd spelling, for the reported label. */
  path: string;
  /** Blob content at that revision. */
  source: string;
  /** Oldest scanned commit that still contains this content at this path. */
  commit: string;
}

/** A single historical blob larger than this is skipped: secrets live in small files. */
const MAX_HISTORY_BLOB = 5 * 1024 * 1024;

/** Read blobs in chunks so a huge repository never lands in memory at once. */
const HISTORY_CHUNK = 64 * 1024 * 1024;

interface BlobRecord {
  path: string;
  sha: string;
  commit: string;
}

/** `git` with binary-safe output, for content that is not guaranteed to be UTF-8. */
function gitBuffer(root: string, args: string[], input?: string): Buffer {
  try {
    return execFileSync("git", ["-C", root, ...args], {
      ...(input !== undefined ? { input } : {}),
      maxBuffer: HISTORY_CHUNK + 16 * 1024 * 1024,
    });
  } catch (error) {
    const stderr = (error as { stderr?: Buffer }).stderr?.toString("utf8").trim();
    throw new Error(`git ${args[0]} failed${stderr ? `: ${stderr}` : ""}`);
  }
}

/**
 * One `git diff-tree --raw -z` record: `:<modes> <oldsha> <newsha> <status>`
 * followed by NUL-separated paths (two for a rename/copy). Only entries that
 * add content are kept: A, C, M, R, T - a deletion has nothing left to scan.
 */
export function parseRawDiff(output: string): Array<{ path: string; sha: string }> {
  const files: Array<{ path: string; sha: string }> = [];
  const tokens = output.split("\0");
  let index = 0;
  while (index < tokens.length) {
    const header = tokens[index];
    index += 1;
    if (!header.startsWith(":")) continue;
    const fields = header.slice(1).split(" ");
    const sha = fields[3] ?? "";
    const status = fields[4] ?? "";
    const twoPaths = status.startsWith("R") || status.startsWith("C");
    // A rename/copy record carries the old path first, then the new one.
    if (twoPaths) index += 1;
    const path = tokens[index];
    index += 1;
    if (!path || !sha || /^0+$/.test(sha) || status.startsWith("D")) continue;
    files.push({ path, sha });
  }
  return files;
}

/**
 * Parse `git cat-file --batch` output into sha -> content. Each record is a
 * `<sha> <type> <size>` header, exactly `size` bytes of content, and a
 * newline; sizes are bytes, so the output is read as a Buffer and decoded per
 * blob (a UTF-8 decode of the whole stream could not be sliced by byte count).
 */
export function parseBatchOutput(output: Buffer): Map<string, string> {
  const contents = new Map<string, string>();
  let offset = 0;
  while (offset < output.length) {
    const newline = output.indexOf(0x0a, offset);
    if (newline < 0) break;
    const header = output.subarray(offset, newline).toString("utf8");
    offset = newline + 1;
    const [sha, type, sizeText] = header.split(" ");
    // "<sha> missing" has no payload; every other record carries `size` bytes.
    if (sha === undefined || sizeText === undefined) continue;
    const size = Number(sizeText);
    if (!Number.isFinite(size) || offset + size > output.length) break;
    // A non-blob record (a commit, a tag) still has a payload: skip it, or
    // its bytes would be read as the next record's header.
    if (type === "blob") contents.set(sha, output.subarray(offset, offset + size).toString("utf8"));
    offset += size;
    // The batch protocol writes one trailing newline after each content.
    if (output[offset] === 0x0a) offset += 1;
  }
  return contents;
}

/**
 * Blob revisions touched by the last `depth` commits reachable from HEAD,
 * oldest commit first, for `scan --history`. Each path+blob pair is read once;
 * a secret that was deleted from the tree is still found in the commit that
 * added it. `include` filters paths before any content is read, so an
 * excluded or ignored file costs one diff line, not a blob read.
 *
 * Throws a readable error when git is missing or the directory is not a
 * repository. A repository without commits has an empty history, not an error.
 */
export function historyScanFiles(
  cwd: string,
  depth: number | "all",
  include?: (path: string) => boolean,
): HistoryFile[] {
  const base = resolve(cwd);
  if (!hasGit()) throw new Error("git is required for --history");
  let root: string;
  let prefix: string;
  try {
    root = git(base, ["rev-parse", "--show-toplevel"]).trim();
    prefix = git(base, ["rev-parse", "--show-prefix"]).trim();
  } catch {
    throw new Error(`not a git repository: ${base}`);
  }
  try {
    git(root, ["rev-parse", "--verify", "--quiet", "HEAD"]);
  } catch {
    return [];
  }
  const from = join(root, prefix);
  const commits = git(root, [
    "rev-list",
    ...(depth === "all" ? [] : [`--max-count=${depth}`]),
    "HEAD",
  ])
    .split("\n")
    .filter(Boolean)
    // rev-list is newest first; oldest first keeps a finding on the commit
    // where it first appears in the scanned window.
    .reverse();

  const records: BlobRecord[] = [];
  const seen = new Set<string>();
  for (const commit of commits) {
    // `-m --first-parent` also diffs a merge against its first parent, so a
    // conflict resolution that adds a secret is scanned; the branch commits
    // are in rev-list themselves, and path+blob dedupe hides the overlap.
    const raw = git(root, [
      "diff-tree", "-r", "-m", "--first-parent", "--root", "--no-commit-id", "--raw", "-z", commit,
    ]);
    for (const { path, sha } of parseRawDiff(raw)) {
      const abs = join(base, relative(from, join(root, path)));
      if (!scannableFrom(from, root, path) || (include && !include(abs))) continue;
      const id = `${abs}\0${sha}`;
      if (seen.has(id)) continue;
      seen.add(id);
      records.push({ path: abs, sha, commit });
    }
  }
  if (records.length === 0) return [];

  const shas = [...new Set(records.map((record) => record.sha))];
  const sizes = new Map<string, number>();
  for (const line of gitBuffer(root, ["cat-file", "--batch-check"], `${shas.join("\n")}\n`).toString("utf8").split("\n")) {
    const [sha, type, size] = line.split(" ");
    if (type === "blob" && sha !== undefined && size !== undefined) sizes.set(sha, Number(size));
  }

  const files: HistoryFile[] = [];
  let chunk: BlobRecord[] = [];
  let chunkShas = new Set<string>();
  let chunkBytes = 0;
  const flush = (): void => {
    if (chunk.length === 0) return;
    const contents = parseBatchOutput(
      gitBuffer(root, ["cat-file", "--batch"], `${[...chunkShas].join("\n")}\n`),
    );
    for (const record of chunk) {
      const source = contents.get(record.sha);
      if (source === undefined) continue;
      files.push({ path: record.path, source, commit: record.commit });
    }
    chunk = [];
    chunkShas = new Set();
    chunkBytes = 0;
  };
  for (const record of records) {
    const size = sizes.get(record.sha);
    if (size === undefined || size > MAX_HISTORY_BLOB) continue;
    if (chunkBytes + size > HISTORY_CHUNK && chunk.length > 0) flush();
    chunk.push(record);
    chunkShas.add(record.sha);
    chunkBytes += size;
  }
  flush();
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
