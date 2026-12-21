import { existsSync, readFileSync } from "node:fs";
import { basename, relative, resolve } from "node:path";
import { duplicateKeys, type EnvEntry } from "./parse.js";
import { gitFileState } from "./git.js";
import {
  isIgnoredPath,
  loadEnvDocument,
  loadIgnoreRules,
  loadSchema,
  walkScanFiles,
} from "./project.js";
import {
  exampleFromSchema,
  typesFromSchema,
  validateEnv,
  type EnvSchema,
  type Issue,
} from "./schema.js";
import { scanText, type Leak } from "./scan.js";

/**
 * `envsentinel doctor`: a read-only project health check. Each check is
 * independent, so one broken file still produces a full report instead of a
 * single thrown error. Only argument errors (handled by the CLI) throw.
 */

export type DoctorStatus = "ok" | "warn" | "error" | "skipped";

export interface DoctorCheck {
  id: string;
  status: DoctorStatus;
  message: string;
  /** Concrete next steps, kept apart from the one-line summary. */
  details?: string[];
}

export interface DoctorReport {
  /** No error, and no warning when strict. */
  ok: boolean;
  checks: DoctorCheck[];
}

export interface DoctorOptions {
  schema?: string;
  env?: string;
  example?: string;
  types?: string;
  /** Also scan the tree for leaked secrets. */
  scan?: boolean;
  /** Treat warnings as failures, like `check --strict`. */
  strict?: boolean;
}

function count(n: number, word: string, plural = `${word}s`): string {
  return `${n} ${n === 1 ? word : plural}`;
}

/**
 * Env files whose git hygiene matters: any env file, whatever it is called
 * (`prod.env`, `secrets.env`), except the committed examples, which are
 * supposed to be tracked.
 */
function isGitCheckedEnv(name: string): boolean {
  return !/^\.env\.(example|sample|template)$/.test(basename(name));
}

function checkSchema(
  cwd: string,
  options: DoctorOptions,
): { check: DoctorCheck; schema?: EnvSchema } {
  try {
    const loaded = loadSchema(cwd, options.schema);
    const label = relative(cwd, loaded.path) || loaded.path;
    return {
      check: {
        id: "schema",
        status: "ok",
        message: `${label} (${count(Object.keys(loaded.schema.fields).length, "field")})`,
      },
      schema: loaded.schema,
    };
  } catch (error) {
    return { check: { id: "schema", status: "error", message: (error as Error).message } };
  }
}

function checkEnvFile(
  cwd: string,
  envName: string,
): { check: DoctorCheck; entries?: EnvEntry[] } {
  const path = resolve(cwd, envName);
  if (!existsSync(path)) {
    return {
      check: {
        id: "env",
        status: "warn",
        message: `missing ${envName}`,
        details: [`create it from the example: cp .env.example ${envName}`],
      },
    };
  }
  try {
    const { entries, skipped } = loadEnvDocument(cwd, envName);
    const details = skipped.map(({ line, reason }) => `line ${line}: ${reason}`);
    return {
      check: {
        id: "env",
        status: details.length > 0 ? "warn" : "ok",
        message: `${envName} (${count(entries.length, "entry", "entries")}${
          details.length > 0 ? `, ${count(details.length, "unreadable line")}` : ""
        })`,
        ...(details.length > 0 ? { details } : {}),
      },
      entries,
    };
  } catch (error) {
    return { check: { id: "env", status: "error", message: (error as Error).message } };
  }
}

function checkValidation(entries: EnvEntry[], schema: EnvSchema | undefined): DoctorCheck {
  const id = "validate";
  if (!schema) return { id, status: "skipped", message: "no schema to validate against" };
  // Object.fromEntries defines own properties: a key named "__proto__" is kept.
  const fileEnv: Record<string, string> = Object.fromEntries(
    entries.map((entry) => [entry.key, entry.value]),
  );
  const result = validateEnv(fileEnv, schema);
  const duplicates: Issue[] = duplicateKeys(entries).map(({ key, count: occurrences }) => ({
    key,
    message: `duplicate assignment (${occurrences} occurrences; the last one wins)`,
    severity: "warning",
  }));
  const issues = [...result.issues, ...duplicates];
  const errors = issues.filter((issue) => issue.severity === "error").length;
  const warnings = issues.length - errors;
  const summary = [errors > 0 ? count(errors, "error") : "", warnings > 0 ? count(warnings, "warning") : ""]
    .filter(Boolean)
    .join(", ");
  return {
    id,
    status: errors > 0 ? "error" : warnings > 0 ? "warn" : "ok",
    message: summary || `${count(Object.keys(result.values).length, "variable")} valid`,
    ...(issues.length > 0 ? { details: issues.map((issue) => `${issue.key}: ${issue.message}`) } : {}),
  };
}

function checkGit(cwd: string, envName: string, present: boolean): DoctorCheck | undefined {
  const id = "git";
  const state = gitFileState(cwd, envName);
  if (!state) {
    // A missing file has nothing to report outside a repository; a present one
    // still gets the explicit skip line.
    return present ? { id, status: "skipped", message: "not a git repository" } : undefined;
  }
  if (state.tracked) {
    // Checked even when the file is gone from the working tree: it is still in
    // the index and in the history, which is exactly what has to be reported.
    return {
      id,
      status: "error",
      message: `${envName} is tracked by git`,
      details: [
        `untrack it: git rm --cached ${envName}`,
        "rotate every value it contained: git history keeps the old content",
      ],
    };
  }
  // "Not ignored" is only a problem for a file that exists: no noise for one
  // that is simply missing.
  if (!present) return undefined;
  if (!state.ignored) {
    return {
      id,
      status: "warn",
      message: `${envName} is not ignored by git`,
      details: [`add it to .gitignore: ${envName}`],
    };
  }
  return { id, status: "ok", message: `${envName} is ignored by git` };
}

/** Compare a generated artifact with the file on disk. */
function checkGenerated(
  id: string,
  cwd: string,
  name: string,
  generated: string,
  regenerate: string,
  optional: boolean,
): DoctorCheck {
  const path = resolve(cwd, name);
  if (!existsSync(path)) {
    return optional
      ? { id, status: "skipped", message: `${name} not found (optional)` }
      : {
          id,
          status: "warn",
          message: `missing ${name}`,
          details: [`generate it: ${regenerate}`],
        };
  }
  let existing: string;
  try {
    existing = readFileSync(path, "utf8");
  } catch (error) {
    return { id, status: "error", message: `${name}: cannot read (${(error as Error).message})` };
  }
  if (existing === generated) return { id, status: "ok", message: `${name} is up to date` };
  return {
    id,
    status: "error",
    message: `${name} is stale`,
    details: [`regenerate it: ${regenerate}`],
  };
}

function checkScan(cwd: string): DoctorCheck {
  const id = "scan";
  try {
    const ignoreRules = loadIgnoreRules(cwd);
    const leaks: Leak[] = [];
    let scanned = 0;
    for (const file of walkScanFiles(cwd)) {
      if (isIgnoredPath(file, ignoreRules)) continue;
      let source: string;
      try {
        source = readFileSync(file, "utf8");
      } catch {
        continue;
      }
      scanned += 1;
      leaks.push(...scanText(relative(cwd, file) || file, source));
    }
    if (leaks.length === 0) {
      return { id, status: "ok", message: `no secrets found in ${count(scanned, "file")}` };
    }
    const files = new Set(leaks.map((leak) => leak.file)).size;
    const shown = leaks.slice(0, 20).map(
      (leak) => `${leak.file}:${leak.line} ${leak.kind}${leak.key ? ` (${leak.key})` : ""}`,
    );
    if (leaks.length > shown.length) shown.push(`… and ${leaks.length - shown.length} more`);
    return {
      id,
      status: "error",
      message: `${count(leaks.length, "potential secret")} in ${count(files, "file")}`,
      details: shown,
    };
  } catch (error) {
    return { id, status: "error", message: (error as Error).message };
  }
}

export function runDoctor(cwd: string, options: DoctorOptions = {}): DoctorReport {
  const envName = options.env ?? ".env";
  const exampleName = options.example ?? ".env.example";
  const typesName = options.types ?? "env.d.ts";
  const checks: DoctorCheck[] = [];

  const { check: schemaCheck, schema } = checkSchema(cwd, options);
  checks.push(schemaCheck);

  const { check: envCheck, entries } = checkEnvFile(cwd, envName);
  checks.push(envCheck);

  checks.push(
    entries === undefined
      ? { id: "validate", status: "skipped", message: `no ${envName} to validate` }
      : checkValidation(entries, schema),
  );

  if (isGitCheckedEnv(envName)) {
    const gitCheck = checkGit(cwd, envName, entries !== undefined);
    if (gitCheck) checks.push(gitCheck);
  }

  if (schema) {
    // A schema whose constraints no placeholder can satisfy is reported like
    // any other broken check instead of aborting the whole doctor report.
    try {
      checks.push(
        checkGenerated("example", cwd, exampleName, exampleFromSchema(schema), "envsentinel example", false),
      );
    } catch (error) {
      checks.push({
        id: "example",
        status: "error",
        message: `cannot generate ${exampleName}`,
        details: [(error as Error).message],
      });
    }
    checks.push(
      checkGenerated(
        "types",
        cwd,
        typesName,
        typesFromSchema(schema),
        `envsentinel types -o ${typesName}`,
        true,
      ),
    );
  } else {
    checks.push({ id: "example", status: "skipped", message: "no schema to generate from" });
    checks.push({ id: "types", status: "skipped", message: "no schema to generate from" });
  }

  if (options.scan) checks.push(checkScan(cwd));

  const failing = checks.some(
    (check) => check.status === "error" || (options.strict === true && check.status === "warn"),
  );
  return { ok: !failing, checks };
}
