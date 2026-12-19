import { jsonErrorReason, readTextFile, stripBom } from "./project.js";
import type { FingerprintedLeak } from "./scan.js";

/**
 * Baselines record findings that a team has already accepted, so a scan can
 * fail only on new ones. An entry never contains a value: matching uses the
 * file, the leak kind, and the SHA-256 fingerprint of the line.
 */

export interface BaselineEntry {
  file: string;
  kind: string;
  key?: string;
  hash: string;
}

export interface Baseline {
  version: 1;
  leaks: BaselineEntry[];
}

/** A baseline may be written on one OS and applied on another. */
function normalizePath(file: string): string {
  return file.replace(/\\/g, "/");
}

function entryId(entry: { file: string; kind: string; hash: string }): string {
  return `${normalizePath(entry.file)}\u0000${entry.kind}\u0000${entry.hash}`;
}

function byText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** Turn current findings into a baseline, de-duplicated and sorted. */
export function baselineFromLeaks(leaks: FingerprintedLeak[]): Baseline {
  const seen = new Map<string, BaselineEntry>();
  for (const leak of leaks) {
    const entry: BaselineEntry = {
      file: leak.file,
      kind: leak.kind,
      ...(leak.key !== undefined ? { key: leak.key } : {}),
      hash: leak.fingerprint,
    };
    const id = entryId(entry);
    if (!seen.has(id)) seen.set(id, entry);
  }
  const entries = [...seen.values()].sort(
    (a, b) => byText(a.file, b.file) || byText(a.kind, b.kind) || byText(a.hash, b.hash),
  );
  return { version: 1, leaks: entries };
}

/**
 * Drop findings the baseline already knows. A finding matches only when file,
 * kind, and fingerprint all match; without a fingerprint it never matches.
 */
export function applyBaseline<T extends { file: string; kind: string; fingerprint?: string }>(
  leaks: T[],
  baseline: Baseline,
): { kept: T[]; suppressed: number } {
  const known = new Set(baseline.leaks.map((entry) => entryId(entry)));
  const kept = leaks.filter(
    (leak) =>
      leak.fingerprint === undefined ||
      !known.has(entryId({ file: leak.file, kind: leak.kind, hash: leak.fingerprint })),
  );
  return { kept, suppressed: leaks.length - kept.length };
}

const ENTRY_KEYS = new Set(["file", "kind", "key", "hash"]);

/** Read and validate a baseline file. Errors are prefixed with the label. */
export function loadBaseline(path: string, label = path): Baseline {
  const content = readTextFile(path, label);
  let raw: unknown;
  try {
    raw = JSON.parse(stripBom(content));
  } catch (error) {
    throw new Error(`${label}: invalid JSON (${jsonErrorReason((error as Error).message)})`);
  }
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new Error(`${label}: expected a JSON object`);
  }
  const data = raw as Record<string, unknown>;
  if (data.version !== 1) {
    throw new Error(`${label}: unsupported baseline version (expected 1)`);
  }
  if (!Array.isArray(data.leaks)) {
    throw new Error(`${label}: "leaks" must be an array`);
  }
  const leaks = data.leaks.map((entry, index): BaselineEntry => {
    const where = `${label}: leaks[${index}]`;
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
      throw new Error(`${where} must be an object`);
    }
    const record = entry as Record<string, unknown>;
    for (const name of Object.keys(record)) {
      if (!ENTRY_KEYS.has(name)) {
        throw new Error(`${where}: unknown property "${name}"`);
      }
    }
    for (const name of ["file", "kind", "hash"] as const) {
      if (typeof record[name] !== "string" || record[name] === "") {
        throw new Error(`${where}: "${name}" must be a non-empty string`);
      }
    }
    if (record.key !== undefined && typeof record.key !== "string") {
      throw new Error(`${where}: "key" must be a string`);
    }
    return {
      file: record.file as string,
      kind: record.kind as string,
      ...(record.key !== undefined ? { key: record.key as string } : {}),
      hash: record.hash as string,
    };
  });
  return { version: 1, leaks };
}
