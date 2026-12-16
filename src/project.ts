import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join, resolve, sep } from "node:path";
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
