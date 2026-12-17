import { existsSync, readFileSync, readdirSync } from "node:fs";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { matchesSegment } from "./glob.js";
import { parseEnvEntries, type EnvEntry, type EnvMap } from "./parse.js";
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
  return message.replace(/, "[\s\S]*" is not valid JSON$/, "").replace(/ is not valid JSON$/, "");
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
  const path = resolve(cwd, name);
  if (!existsSync(path)) return [];
  let content: string;
  try {
    content = readFileSync(path, "utf8");
  } catch (error) {
    throw new Error(`${name}: cannot read env file (${(error as Error).message})`);
  }
  return parseEnvEntries(content);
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

/** Committed scan skips, read from `.envsentinelignore` next to the scan root. */
export interface IgnoreRules {
  /** Absolute directory the patterns are relative to. */
  base: string;
  /** Each pattern split into path segments. */
  patterns: string[][];
}

function patternSegments(line: string): string[] {
  return line
    .replaceAll("\\", "/")
    .replace(/^\/+|\/+$/g, "")
    .split("/")
    .filter((part) => part !== "" && part !== ".");
}

/**
 * Read `<base>/.envsentinelignore`, or undefined when the file is missing
 * or has no pattern. A file that exists but cannot be read is an error, not
 * a silent "no rules": skipping the skip list could hide a leak. One pattern
 * per line, relative to `base`; blank lines and lines starting with `#` are
 * ignored. `*` matches inside one path segment and a `**` segment matches
 * any number of segments, and a pattern matches a path when it matches its
 * leading segments, so a directory pattern ignores the whole subtree. There
 * is no negation: a skipped path is skipped.
 */
export function loadIgnoreRules(base: string): IgnoreRules | undefined {
  const dir = resolve(base);
  const path = resolve(dir, IGNORE_FILE);
  if (!existsSync(path)) return undefined;
  const patterns = readTextFile(path, IGNORE_FILE)
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line !== "" && !line.startsWith("#"))
    .map(patternSegments)
    .filter((parts) => parts.length > 0);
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

/** Whether an ignore pattern matches a path or one of its parent directories. */
export function isIgnoredPath(file: string, rules: IgnoreRules | undefined): boolean {
  if (!rules) return false;
  const rel = relative(rules.base, resolve(file));
  // "" is the base itself; a path outside the base is not addressed by its file.
  // Only ".." itself and "../" leave it: a name that merely starts with dots
  // (a directory called "..fixtures") is still inside.
  if (!rel || rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel)) return false;
  const segments = rel.replaceAll("\\", "/").split("/");
  return rules.patterns.some((parts) => matchesPattern(parts, segments));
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
