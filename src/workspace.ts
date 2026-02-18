import { existsSync, readdirSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { jsonErrorReason, readTextFile, stripBom } from "./project.js";
import { shouldSkipDir } from "./scan.js";

export const WORKSPACE_FILE = "envsentinel.workspace.json";

export interface Workspace {
  /** Absolute package directories, sorted and de-duplicated. */
  packages: string[];
}

function matchesSegment(pattern: string, name: string): boolean {
  if (!pattern.includes("*")) return pattern === name;
  const body = pattern
    .split("*")
    .map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
    .join("[^/]*");
  return new RegExp(`^${body}$`).test(name);
}

/** Expand one package pattern. `*` matches inside a single path segment. */
function expandPattern(cwd: string, pattern: string): string[] {
  const segments = pattern.replaceAll("\\", "/").replace(/\/+$/, "").split("/");
  let bases = [cwd];
  for (const segment of segments) {
    const next: string[] = [];
    for (const base of bases) {
      if (!segment.includes("*")) {
        next.push(resolve(base, segment));
        continue;
      }
      let entries;
      try {
        entries = readdirSync(base, { withFileTypes: true });
      } catch {
        continue;
      }
      for (const entry of entries) {
        if (!entry.isDirectory()) continue;
        // A wildcard is a package glob, not a filesystem dump: skip hidden
        // directories and build/vendor output. An explicit pattern (no `*`)
        // can still address them.
        if (entry.name.startsWith(".") || shouldSkipDir(entry.name)) continue;
        if (matchesSegment(segment, entry.name)) {
          next.push(join(base, entry.name));
        }
      }
    }
    bases = next;
  }
  return bases.filter((dir) => existsSync(dir) && statSync(dir).isDirectory());
}

export function loadWorkspace(cwd: string): Workspace {
  const path = resolve(cwd, WORKSPACE_FILE);
  if (!existsSync(path)) {
    throw new Error(`${WORKSPACE_FILE} not found in ${cwd}`);
  }
  const content = readTextFile(path, WORKSPACE_FILE);
  let raw: unknown;
  try {
    raw = JSON.parse(stripBom(content));
  } catch (error) {
    throw new Error(`${WORKSPACE_FILE}: invalid JSON (${jsonErrorReason((error as Error).message)})`);
  }
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new Error(`${WORKSPACE_FILE}: expected a JSON object`);
  }
  const patterns = (raw as Record<string, unknown>).packages;
  if (
    !Array.isArray(patterns) ||
    patterns.length === 0 ||
    patterns.some((pattern) => typeof pattern !== "string" || pattern.trim() === "")
  ) {
    throw new Error(`${WORKSPACE_FILE}: "packages" must be a non-empty array of directory patterns`);
  }
  for (const pattern of patterns as string[]) {
    if (pattern.startsWith("/") || /^[A-Za-z]:[\\/]/.test(pattern)) {
      throw new Error(`${WORKSPACE_FILE}: package pattern must be relative: "${pattern}"`);
    }
  }
  const packages = [...new Set((patterns as string[]).flatMap((pattern) => expandPattern(cwd, pattern)))].sort();
  if (packages.length === 0) {
    throw new Error(`${WORKSPACE_FILE}: no packages matched ${(patterns as string[]).join(", ")}`);
  }
  return { packages };
}
