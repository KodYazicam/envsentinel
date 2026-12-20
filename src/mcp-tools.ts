import { existsSync, readFileSync, statSync } from "node:fs";
import { relative, resolve } from "node:path";
import { duplicateKeys, ownValue, parseEnv, setOwn } from "./parse.js";
import { isExcludedPath, isIgnoredPath, loadIgnoreRules, loadEnvDocument, loadSchema, readTextFile, walkScanFiles } from "./project.js";
import {
  exampleFromSchema,
  typesFromSchema,
  validateEnv,
  type Issue,
} from "./schema.js";
import { diffExample, scanText, type Leak } from "./scan.js";
import { expandEnv } from "./expand.js";
import { defaultSchemaName, schemaFromEnv } from "./init.js";
import { runDoctor, type DoctorReport } from "./doctor.js";

export interface ProjectInput {
  root?: string;
  schema?: string;
}

export interface ValidateEnvInput extends ProjectInput {
  env?: string;
  strict?: boolean;
  strictFile?: boolean;
  /** Resolve $NAME / ${NAME} references before validating (like check --expand). */
  expand?: boolean;
}

export interface ValidateEnvOutput {
  ok: boolean;
  schema: string;
  env: string;
  variables: number;
  issues: Issue[];
}

export interface GeneratedOutput {
  schema: string;
  content: string;
}

export interface ScanSecretsInput {
  root?: string;
  text?: string;
  /** Files or directories to skip, relative to root. */
  exclude?: string[];
  limit?: number;
  /** Also flag high-entropy values assigned to credential-looking keys, and passwords embedded in URLs. */
  entropy?: boolean;
}

export interface ScanSecretsOutput {
  root: string | null;
  scannedFiles: number;
  count: number;
  truncated: boolean;
  leaks: Leak[];
}

export interface InitSchemaInput {
  root?: string;
  env?: string;
  name?: string;
}

export interface InitSchemaOutput {
  env: string;
  content: string;
}

export interface DiffEnvInput {
  root?: string;
  example?: string;
  env?: string;
}

export interface DiffEnvOutput {
  ok: boolean;
  example: string;
  env: string;
  missing: string[];
  extra: string[];
}

export interface DoctorInput {
  root?: string;
  schema?: string;
  env?: string;
  example?: string;
  types?: string;
  /** Also scan the tree for leaked secrets. */
  scan?: boolean;
  /** Treat warnings as failures, like the CLI's --strict. */
  strict?: boolean;
}

/** Same shape as the CLI's `doctor --json`: status, message, and hints only. */
export type DoctorOutput = DoctorReport;

const DEFAULT_SCAN_LIMIT = 500;

function schemaLabel(root: string, path: string): string {
  return relative(root, path) || path;
}

/**
 * The public leak shape. scanText carries a line fingerprint for baseline
 * matching; like the CLI's --json, the MCP report must not expose it.
 */
function publicLeak(leak: Leak): Leak {
  return {
    file: leak.file,
    line: leak.line,
    kind: leak.kind,
    ...(leak.key !== undefined ? { key: leak.key } : {}),
  };
}

export function validateEnvironment(input: ValidateEnvInput = {}): ValidateEnvOutput {
  const root = resolve(input.root ?? process.cwd());
  const loaded = loadSchema(root, input.schema);
  const envName = input.env ?? ".env";
  const { entries, skipped } = loadEnvDocument(root, envName);
  // Object.fromEntries defines own properties: a key named "__proto__" is kept.
  let fileEnv: Record<string, string> = Object.fromEntries(
    entries.map((entry) => [entry.key, entry.value]),
  );
  // Same as the CLI: opt-in expansion, and strictFile also hides process.env
  // from references (MCP defaults to strictFile).
  let expandIssues: Issue[] = [];
  if (input.expand ?? false) {
    const expanded = expandEnv(fileEnv, {
      fallback: (input.strictFile ?? true) ? undefined : process.env,
    });
    fileEnv = expanded.env;
    expandIssues = expanded.issues;
  }
  const merged: Record<string, string | undefined> = { ...fileEnv };
  if (!(input.strictFile ?? true)) {
    for (const key of Object.keys(loaded.schema.fields)) {
      if (!Object.hasOwn(merged, key)) {
        const fromProcess = ownValue(process.env, key);
        if (fromProcess !== undefined) setOwn(merged, key, fromProcess);
      }
    }
  }

  const result = validateEnv(merged, loaded.schema);
  const duplicates: Issue[] = duplicateKeys(entries).map(({ key, count }) => ({
    key,
    message: `duplicate assignment (${count} occurrences; the last one wins)`,
    severity: "warning",
  }));
  // Same as the CLI: a line the parser cannot read is a warning, never a
  // silent drop. The content is not echoed, only the line number and reason.
  const unreadable: Issue[] = skipped.map(({ line, reason }) => ({
    key: `<line ${line}>`,
    message: reason,
    severity: "warning",
    line,
  }));
  const warnings = [
    ...expandIssues,
    ...result.issues.filter((issue) => issue.severity === "warning"),
    ...duplicates,
    ...unreadable,
  ];
  const strictFailed = (input.strict ?? false) && warnings.length > 0;
  // Same as the CLI: an issue that belongs to a key points at its assignment
  // line (the last one when the key repeats), so a client can jump to it.
  const lines = new Map<string, number>();
  for (const entry of entries) {
    if (entry.line !== undefined) lines.set(entry.key, entry.line);
  }
  const withLine = (issue: Issue): Issue => {
    const line = lines.get(issue.key);
    return line === undefined ? issue : { ...issue, line };
  };
  const issues: Issue[] = strictFailed
    ? [
        ...expandIssues.map(withLine),
        ...result.issues.map(withLine),
        ...duplicates.map(withLine),
        ...unreadable,
        { key: "--strict", message: "warnings are not allowed", severity: "error" },
      ]
    : [
        ...expandIssues.map(withLine),
        ...result.issues.map(withLine),
        ...duplicates.map(withLine),
        ...unreadable,
      ];

  return {
    ok: result.ok && !strictFailed,
    schema: schemaLabel(root, loaded.path),
    env: envName,
    variables: Object.keys(result.values).length,
    issues,
  };
}

export function generateExample(input: ProjectInput = {}): GeneratedOutput {
  const root = resolve(input.root ?? process.cwd());
  const loaded = loadSchema(root, input.schema);
  return {
    schema: schemaLabel(root, loaded.path),
    content: exampleFromSchema(loaded.schema),
  };
}

export function generateTypes(input: ProjectInput = {}): GeneratedOutput {
  const root = resolve(input.root ?? process.cwd());
  const loaded = loadSchema(root, input.schema);
  return {
    schema: schemaLabel(root, loaded.path),
    content: typesFromSchema(loaded.schema),
  };
}

export function scanSecrets(input: ScanSecretsInput = {}): ScanSecretsOutput {
  const limit = Math.max(1, Math.min(input.limit ?? DEFAULT_SCAN_LIMIT, 5_000));
  if (input.text !== undefined) {
    const leaks = scanText("<text>", input.text, { entropy: input.entropy }).map(publicLeak);
    return {
      root: null,
      scannedFiles: 1,
      count: leaks.length,
      truncated: leaks.length > limit,
      leaks: leaks.slice(0, limit),
    };
  }

  const root = resolve(input.root ?? process.cwd());
  // walkScanFiles() deliberately tolerates unreadable subdirectories, but a
  // missing root must not look like a clean scan.
  if (!existsSync(root)) throw new Error(`scan root not found: ${root}`);
  if (!statSync(root).isDirectory()) throw new Error(`scan root is not a directory: ${root}`);
  const files = walkScanFiles(root);
  const excludes = (input.exclude ?? []).map((path) => resolve(root, path));
  const ignoreRules = loadIgnoreRules(root);
  const leaks: Leak[] = [];
  let scannedFiles = 0;
  for (const file of files) {
    if (isExcludedPath(file, excludes) || isIgnoredPath(file, ignoreRules)) continue;
    let source: string;
    try {
      source = readFileSync(file, "utf8");
    } catch {
      continue;
    }
    scannedFiles += 1;
    leaks.push(...scanText(relative(root, file) || file, source, { entropy: input.entropy }).map(publicLeak));
  }
  return {
    root,
    scannedFiles,
    count: leaks.length,
    truncated: leaks.length > limit,
    leaks: leaks.slice(0, limit),
  };
}

/**
 * Infer a schema from an existing env file, like `envsentinel init`, and
 * return the JSON instead of writing it. Values are never copied.
 */
export function initSchema(input: InitSchemaInput = {}): InitSchemaOutput {
  const root = resolve(input.root ?? process.cwd());
  const envName = input.env ?? ".env";
  const envPath = resolve(root, envName);
  if (!existsSync(envPath)) throw new Error(`missing ${envName}`);
  const source = readTextFile(envPath, envName);
  const schema = schemaFromEnv(source, input.name ?? defaultSchemaName(root));
  return { env: envName, content: `${JSON.stringify(schema, null, 2)}\n` };
}

export function diffEnv(input: DiffEnvInput = {}): DiffEnvOutput {
  const root = resolve(input.root ?? process.cwd());
  const exampleName = input.example ?? ".env.example";
  const envName = input.env ?? ".env";
  const examplePath = resolve(root, exampleName);
  if (!existsSync(examplePath)) {
    throw new Error(`missing ${exampleName}`);
  }
  const example = parseEnv(readTextFile(examplePath, exampleName));
  const envPath = resolve(root, envName);
  const env = existsSync(envPath) ? parseEnv(readTextFile(envPath, envName)) : {};
  const { missing, extra } = diffExample(Object.keys(example), Object.keys(env));
  return {
    ok: missing.length === 0,
    example: exampleName,
    env: envName,
    missing,
    extra,
  };
}

/**
 * The whole project health check, like `envsentinel doctor --json`: schema,
 * env file, validation, git hygiene, generated files, and an optional secret
 * scan. Every check is independent, so a broken file still yields a full
 * report; messages and details never contain env values.
 */
export function doctorProject(input: DoctorInput = {}): DoctorOutput {
  const root = resolve(input.root ?? process.cwd());
  return runDoctor(root, {
    schema: input.schema,
    env: input.env,
    example: input.example,
    types: input.types,
    scan: input.scan,
    strict: input.strict,
  });
}
