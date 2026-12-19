import { existsSync, readFileSync, readdirSync } from "node:fs";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { matchesSegment } from "./glob.js";
import { parseEnvDocument, type EnvDocument, type EnvEntry, type EnvMap } from "./parse.js";
import { parseSchema, type EnvSchema } from "./schema.js";
import { isScannableFile, shouldSkipDir } from "./scan.js";

export interface LoadedSchema {
  schema: EnvSchema;
  path: string;
}

/** Strip a UTF-8 BOM: Windows editors add one and JSON.parse rejects it. */
export function stripBom(text: string): string {
  return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
}

/**
 * V8 appends a snippet of the input to JSON.parse errors. Schema files can
 * contain secret-looking defaults, so keep only the reason.
 */
export function jsonErrorReason(message: string): string {
  // V8 quotes the offending input after the reason; long inputs are quoted
  // with a leading `...`. Drop the whole quoted snippet either way.
  return message
    .replace(/, (?:\.\.\.)?"[\s\S]*" is not valid JSON$/, "")
    .replace(/ is not valid JSON$/, "");
}

/** Read a text file, prefixing I/O failures with the caller's label. */
export function readTextFile(path: string, label: string): string {
  try {
    return readFileSync(path, "utf8");
  } catch (error) {
    throw new Error(`${label}: cannot read (${(error as Error).message})`);
  }
}

export function loadSchema(cwd: string, explicit?: string): LoadedSchema {
  const candidates = explicit ? [explicit] : ["env.schema.json", "envsentinel.schema.json"];
  for (const name of candidates) {
    const path = resolve(cwd, name);
    if (!existsSync(path)) continue;
    let raw: unknown;
    let content: string;
    try {
      content = readFileSync(path, "utf8");
    } catch (error) {
      throw new Error(`${name}: cannot read schema (${(error as Error).message})`);
    }
    try {
      raw = JSON.parse(stripBom(content));
    } catch (error) {
      throw new Error(`${name}: invalid JSON (${jsonErrorReason((error as Error).message)})`);
    }
    return { schema: parseSchema(raw, name), path };
  }
  throw new Error(
    `schema not found (looked for ${candidates.join(", ")}). Create env.schema.json, then: envsentinel example`,
  );
}

export function loadEnvEntries(cwd: string, name: string): EnvEntry[] {
  return loadEnvDocument(cwd, name).entries;
}

/**
 * Read an env file with its diagnostics: the assignments plus the lines that
 * are neither blank, a comment, nor a readable assignment.
 */
export function loadEnvDocument(cwd: string, name: string): EnvDocument {
  const path = resolve(cwd, name);
  if (!existsSync(path)) return { entries: [], skipped: [] };
  let content: string;
  try {
    content = readFileSync(path, "utf8");
  } catch (error) {
    throw new Error(`${name}: cannot read env file (${(error as Error).message})`);
  }
  return parseEnvDocument(content);
}

export function loadEnvFile(cwd: string, name: string): EnvMap {
  // A later assignment for the same key wins; fromEntries keeps "__proto__".
  return Object.fromEntries(
    loadEnvEntries(cwd, name).map((entry) => [entry.key, entry.value]),
  );
}

/**
 * Whether a path is an excluded path or inside an excluded directory. Both
 * sides are resolved first, so relative and absolute spellings agree.
 */
export function isExcludedPath(file: string, excludes: string[]): boolean {
  const abs = resolve(file);
  return excludes.some((exclude) => {
    const dir = resolve(exclude);
    const prefix = dir.endsWith(sep) ? dir : `${dir}${sep}`;
    return abs === dir || abs.startsWith(prefix);
  });
}

export const IGNORE_FILE = ".envsentinelignore";

/** One `.envsentinelignore` line, split into path segments. */
export interface IgnorePattern {
  /** The pattern path, split into segments. */
  parts: string[];
  /** A leading `!` re-includes a path matched by an earlier pattern. */
  negated: boolean;
}

/** Committed scan skips, read from `.envsentinelignore` next to the scan root. */
export interface IgnoreRules {
  /** Absolute directory the patterns are relative to. */
  base: string;
  /** Patterns in file order: the last matching one decides. */
  patterns: IgnorePattern[];
}

function patternSegments(line: string): string[] {
  return line
    .replaceAll("\\", "/")
    .replace(/^\/+|\/+$/g, "")
    .split("/")
    .filter((part) => part !== "" && part !== ".");
}

function ignorePattern(line: string): IgnorePattern | undefined {
  // A leading "!" negates. A literal name starting with "!" is written
  // "./!name": the "." segment is dropped, so the pattern still matches it.
  const negated = line.startsWith("!");
  const parts = patternSegments(negated ? line.slice(1) : line);
  return parts.length > 0 ? { parts, negated } : undefined;
}

/**
 * Read `<base>/.envsentinelignore`, or undefined when the file is missing
 * or has no pattern. A file that exists but cannot be read is an error, not
 * a silent "no rules": skipping the skip list could hide a leak. One pattern
 * per line, relative to `base`; blank lines and lines starting with `#` are
 * ignored. `*` matches inside one path segment and a `**` segment matches
 * any number of segments, and a pattern matches a path when it matches its
 * leading segments, so a directory pattern ignores the whole subtree. A
 * leading `!` re-includes a path matched by an earlier pattern; the last
 * matching pattern wins, and `./!name` matches a literal name starting
 * with `!`.
 */
export function loadIgnoreRules(base: string): IgnoreRules | undefined {
  const dir = resolve(base);
  const path = resolve(dir, IGNORE_FILE);
  if (!existsSync(path)) return undefined;
  const patterns = readTextFile(path, IGNORE_FILE)
    .split(/\r\n|\n|\r/)
    .map((line) => line.trim())
    .filter((line) => line !== "" && !line.startsWith("#"))
    .map(ignorePattern)
    .filter((pattern): pattern is IgnorePattern => pattern !== undefined);
  return patterns.length > 0 ? { base: dir, patterns } : undefined;
}

/**
 * Whether a pattern matches the leading segments of a path. `**` matches zero
 * or more segments; every other segment goes through the single-segment
 * matcher. The visited set keeps a path with many `**` from going exponential.
 */
function matchesPattern(parts: string[], segments: string[]): boolean {
  const seen = new Set<string>();
  const walk = (pi: number, si: number): boolean => {
    if (pi === parts.length) return true;
    const state = `${pi}:${si}`;
    if (seen.has(state)) return false;
    seen.add(state);
    if (parts[pi] === "**") {
      for (let skip = 0; si + skip <= segments.length; skip += 1) {
        if (walk(pi + 1, si + skip)) return true;
      }
      return false;
    }
    if (si >= segments.length) return false;
    return matchesSegment(parts[pi], segments[si]) && walk(pi + 1, si + 1);
  };
  return walk(0, 0);
}

/**
 * Whether an ignore pattern matches a path or one of its parent directories.
 * Patterns are applied in file order and the last match wins, so a `!` line
 * can re-include a file inside an ignored tree.
 */
export function isIgnoredPath(file: string, rules: IgnoreRules | undefined): boolean {
  if (!rules) return false;
  const rel = relative(rules.base, resolve(file));
  // "" is the base itself; a path outside the base is not addressed by its file.
  // Only ".." itself and "../" leave it: a name that merely starts with dots
  // (a directory called "..fixtures") is still inside.
  if (!rel || rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel)) return false;
  const segments = rel.replaceAll("\\", "/").split("/");
  let ignored = false;
  for (const pattern of rules.patterns) {
    if (matchesPattern(pattern.parts, segments)) ignored = !pattern.negated;
  }
  return ignored;
}

export function walkScanFiles(dir: string, acc: string[] = []): string[] {
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return acc;
  }
  // Stable order keeps scan --json output deterministic across platforms.
  entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  for (const entry of entries) {
    if (shouldSkipDir(entry.name)) continue;
    // A repository can contain symlinks to files outside the requested scan root.
    // Do not follow those links and disclose out-of-scope secret metadata.
    if (entry.isSymbolicLink()) continue;
    const abs = join(dir, entry.name);
    if (entry.isDirectory()) walkScanFiles(abs, acc);
    else if (
      // Only regular files: reading a FIFO, socket, or device can block forever.
      entry.isFile() &&
      isScannableFile(entry.name)
    ) {
      acc.push(abs);
    }
  }
  return acc;
}
