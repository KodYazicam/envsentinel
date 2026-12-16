import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { parseEnv, type EnvMap } from "./parse.js";
import { parseSchema, type EnvSchema } from "./schema.js";
import { shouldScanFile, shouldSkipDir } from "./scan.js";

export interface LoadedSchema {
  schema: EnvSchema;
  path: string;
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
      raw = JSON.parse(content);
    } catch (error) {
      throw new Error(`${name}: invalid JSON (${(error as Error).message})`);
    }
    return { schema: parseSchema(raw, name), path };
  }
  throw new Error(
    `schema not found (looked for ${candidates.join(", ")}). Create env.schema.json, then: envsentinel example`,
  );
}

export function loadEnvFile(cwd: string, name: string): EnvMap {
  const path = resolve(cwd, name);
  if (!existsSync(path)) return {};
  let content: string;
  try {
    content = readFileSync(path, "utf8");
  } catch (error) {
    throw new Error(`${name}: cannot read env file (${(error as Error).message})`);
  }
  return parseEnv(content);
}

export function walkScanFiles(dir: string, acc: string[] = []): string[] {
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return acc;
  }
  for (const entry of entries) {
    if (shouldSkipDir(entry.name)) continue;
    // A repository can contain symlinks to files outside the requested scan root.
    // Do not follow those links and disclose out-of-scope secret metadata.
    if (entry.isSymbolicLink()) continue;
    const abs = join(dir, entry.name);
    if (entry.isDirectory()) walkScanFiles(abs, acc);
    else if (
      (/\.(env|ts|js|mjs|cjs|json|yml|yaml|md|py)$/i.test(entry.name) || entry.name.startsWith(".env")) &&
      shouldScanFile(entry.name)
    ) {
      acc.push(abs);
    }
  }
  return acc;
}
