#!/usr/bin/env node
import { existsSync, lstatSync, readFileSync, readlinkSync, realpathSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, isAbsolute, join, resolve, relative } from "node:path";
import { formatEnvValue, duplicateKeys, ownValue, parseEnv, setOwn } from "./parse.js";
import { validateEnv, exampleFromSchema, typesFromSchema, type Issue } from "./schema.js";
import { scanTextWithFingerprints, diffExample, isScannableFile, type FingerprintedLeak } from "./scan.js";
import { applyBaseline, baselineFromLeaks, loadBaseline, type Baseline } from "./baseline.js";
import { sarifFromLeaks } from "./sarif.js";
import { isExcludedPath, isIgnoredPath, loadIgnoreRules, loadSchema, loadEnvDocument, readTextFile, walkScanFiles } from "./project.js";
import { changedScanFiles, historyScanFiles, stagedScanFiles } from "./git.js";
import { loadWorkspace } from "./workspace.js";
import { expandEnv } from "./expand.js";
import { readStdin } from "./stdin.js";
import { defaultSchemaName, schemaFromEnv } from "./init.js";
import { runDoctor, type DoctorOptions, type DoctorReport } from "./doctor.js";
import { hookStatus, installHook, uninstallHook } from "./hook.js";
import { invokedDirectly } from "./main.js";
import { packageVersion } from "./version.js";

function help(): string {
  return `
envsentinel — validate env files, scan secrets, generate types

One JSON schema drives the CLI: check, scan, example, types, diff, init, doctor.
Nothing is uploaded. There is no cloud.

Usage:
  envsentinel check [--schema file] [--env file] [--strict] [--strict-file] [--expand] [--fix] [--json | --github] [--workspace]
  envsentinel scan [dir | -] [--exclude path]... [--staged | --since ref | --history [--depth n]] [--entropy] [--json | --sarif | --github] [--baseline file | --write-baseline file]
  envsentinel example [--schema file] [-o | --out .env.example] [--check] [--workspace]
  envsentinel types [--schema file] [-o | --out env.d.ts] [--check] [--workspace]
  envsentinel diff [--example .env.example] [--env .env] [--json] [--workspace]
  envsentinel init [--env .env] [-o | --out env.schema.json] [--force]
  envsentinel doctor [--schema file] [--env file] [--example file] [--types file] [--json | --github] [--scan] [--strict] [--workspace]
  envsentinel hook [install | uninstall | status]
  envsentinel mcp

MCP:
  envsentinel mcp starts a stdio Model Context Protocol server for AI agents.
  Tools: validate_env, scan_secrets, generate_example, generate_types, init_schema, diff_env, doctor.

Default schema: env.schema.json  (or envsentinel.schema.json)
Default env:    .env

check:
  Reads --env, then fills missing schema keys from process.env unless
  --strict-file is set. --expand first resolves $NAME / \${NAME} references
  (also \${NAME:-default} / \${NAME-default}, nested defaults, and a
  backslash-escaped dollar) against the env file and, unless --strict-file,
  process.env; an undefined, circular, or too-deep reference is a warning
  and expands to empty. Unknown keys, duplicate assignments, and lines the
  parser cannot read (reported by line number and reason, never content)
  are warnings unless --strict is set (then they fail the run). Empty
  values fall back to the field default when one is declared. --fix
  appends missing keys that have a default to the env file (creating it
  if needed) before validating; only key names are reported. --json
  prints a machine-readable report (issues and counts only, never
  values). --github prints GitHub Actions annotations (::error /
  ::warning / ::notice) with the env file and assignment line instead.

scan:
  Walks source-like files and reports AWS / GitHub / GitLab / OpenAI /
  OpenRouter / Anthropic / Groq / Perplexity / Stripe / Slack / Discord /
  Google / Telegram / npm / Hugging Face / DigitalOcean / SendGrid / Shopify /
  Square / Linear / Supabase / Pulumi / New Relic / Postman / Notion / Airtable /
  Sentry / Sonar / Databricks / Replicate / Mailchimp / Brevo / PlanetScale /
  Docker Hub / RubyGems / PyPI / Twilio / Plaid / Firebase / xAI / Vault /
  Mapbox / Grafana / Doppler / Terraform Cloud / age / JWT / PEM shapes. Skips
  node_modules, .git, dist, .venv, vendor, lockfiles, and .env.example.
  --exclude skips another file or directory (resolved from the current
  directory; repeat the flag for more paths).
  --staged scans the content staged in git (the index) instead of the
  working tree, for a pre-commit hook; it cannot be combined with a target.
  --since scans only the working-tree files that differ from a git ref
  (committed, staged, or not; deletions are skipped); it cannot be
  combined with --staged or a target.
  --history scans every blob touched by the last --depth commits reachable
  from HEAD (default 100; --depth all for the whole history), oldest first,
  instead of the working tree. A finding reports the oldest scanned commit
  that still contains it, so a secret deleted from the tree is still found.
  It cannot be combined with --staged, --since, or a target, and a shallow
  clone only has the commits it fetched.
  --entropy also flags long random-looking values assigned to credential-
  like keys and passwords embedded in URL values (a heuristic, off by
  default).
  A target of - reads stdin instead of a file (reported as <stdin>); it
  cannot be combined with --staged or --exclude. ./- still scans a file
  named -.
  --json prints one JSON object with the leak list (no secret values).
  --sarif prints a SARIF 2.1.0 log instead, for GitHub code scanning.
  --github prints GitHub Actions annotations instead (one ::error per leak,
  with the file, line, kind, and variable name; never a value).
  --baseline suppresses findings recorded in a baseline file (same file,
  kind, and line fingerprint), so only new findings fail the run;
  --write-baseline records the current findings into one instead
  (- prints it to stdout; an env file path is refused).

example / types:
  Generate .env.example / env.d.ts from the schema. -o - prints to stdout.
  --check reports whether the output file is current instead of writing it
  (exit 1 when it is stale or missing). Example placeholders honor pattern,
  length, enum, and numeric bounds; a required field whose constraints no
  placeholder can satisfy is an error (set a matching default). Writing
  over an env file is refused.

diff:
  Compares .env with .env.example: a key missing from .env fails the run,
  extra keys are only reported. --json prints one object instead
  ({"ok","example","env","missing","extra"}); --workspace --json prints
  {"ok","packages"} for every package.

workspace:
  --workspace runs check, example, types, diff, or doctor in every package
  listed in envsentinel.workspace.json at the current directory. Patterns
  are relative directory globs; * matches inside one path segment. Options
  apply per package. check / doctor --workspace --json print one aggregate
  object.

init:
  Infers env.schema.json from an existing env file: types come from each
  value, keys that look secret get "secret": true, and comment lines above
  a key become its description. Values are never copied into the schema.
  Refuses to overwrite an existing file unless --force is passed, and never
  writes over an env file; -o - prints the schema to stdout.

doctor:
  Runs a project health check without changing anything: the schema
  loads, the env file parses and validates against it (file content only;
  process.env is not filled in), .env is not tracked by git and is
  ignored, and .env.example / env.d.ts are current when present.
  --scan also scans the tree for leaked secrets (the skip list and
  .envsentinelignore apply). Warnings do not fail the run unless
  --strict is set. --json prints one object ({ ok, checks }) with no
  env values; --github prints one Actions annotation per failing check
  instead.

hook:
  Manages the pre-commit hook that runs scan --staged, in the hooks
  directory git actually uses (core.hooksPath is honoured). install
  creates the hook when missing or appends a marked block to an existing
  one (its lines are kept), and is idempotent; the hook prefers
  node_modules/.bin/envsentinel over a global binary. uninstall removes
  only the marked block and deletes the file when nothing else is left.
  status (also the default) reports the path and whether it is installed.

License: Apache-2.0.
https://github.com/KodYazicam/envsentinel
`.trim();
}

function mcpHelp(): string {
  return `
envsentinel mcp — Model Context Protocol server

Usage:
  envsentinel mcp

Starts a stdio MCP server. stdout is reserved for the protocol; diagnostics
go to stderr. The server exposes:

  validate_env      Validate .env against the schema; never returns values.
  scan_secrets      Scan a tree or text for leaked secrets.
  generate_example  Generate .env.example content.
  generate_types    Generate env.d.ts content.
  init_schema       Infer env.schema.json content from .env.
  diff_env          Compare .env with .env.example.
  doctor            One-command project health check, like the CLI.

Example client configuration:

  {
    "mcpServers": {
      "envsentinel": {
        "command": "npx",
        "args": ["-y", "@kodyazicam/envsentinel", "mcp"]
      }
    }
  }

Runs locally. No network access, no API key, and no telemetry.
`.trim();
}

function writeOutput(cwd: string, out: string, content: string): void {
  try {
    writeFileSync(resolve(cwd, out), content);
  } catch (error) {
    throw new Error(`${out}: cannot write file (${(error as Error).message})`);
  }
}

/**
 * Whether two paths name the same file. Both sides are resolved first, and an
 * existing symlink is followed, so `-o link-to-env` is caught too.
 */
function sameFile(a: string, b: string): boolean {
  const left = resolve(a);
  const right = resolve(b);
  if (left === right) return true;
  try {
    // Hardlinks share an inode but not a path name, so realpath alone misses
    // them: init -o hardlink-to-.env would still overwrite the source.
    const first = statSync(left);
    const second = statSync(right);
    if (first.ino !== 0 && first.dev === second.dev && first.ino === second.ino) return true;
  } catch {
    // One side does not exist (yet): fall through to the path spelling.
  }
  try {
    return realpathSync(left) === realpathSync(right);
  } catch {
    return false;
  }
}

/**
 * The path a write would really land on. `realpathSync` covers an existing
 * target and every symlink hop on the way, but throws for a dangling link, so
 * the link chain is followed by hand and the nearest existing ancestor is
 * canonicalised instead.
 */
function realTarget(path: string, depth = 0): string {
  // A chain this long is not followed to the end. The caller fails closed:
  // writing through links it could not resolve could clobber any file.
  if (depth > 32) throw new Error("symlink chain too long");
  let link: string | undefined;
  try {
    if (lstatSync(path).isSymbolicLink()) link = readlinkSync(path);
  } catch {
    // Missing or unreadable: resolve the part of the path that exists.
  }
  // Recursing outside the try: a "chain too long" error from deeper in the
  // chain must reach the caller, not be swallowed as "unreadable".
  if (link !== undefined) return realTarget(resolve(dirname(path), link), depth + 1);
  const missing: string[] = [];
  let current = path;
  for (;;) {
    try {
      return join(realpathSync(current), ...missing.reverse());
    } catch {
      const parent = dirname(current);
      if (parent === current) return path;
      missing.push(basename(current));
      current = parent;
    }
  }
}

/**
 * Whether a path is an environment file rather than a generated artifact.
 * An output generator must never replace one of these: the content is real
 * configuration (often production secrets), not a file it owns.
 */
function isEnvOutput(path: string): boolean {
  const base = basename(path);
  if (/^\.env\.(example|sample|template)$/.test(base)) return false;
  return (
    base === "env" ||
    base === ".env" ||
    base === ".envrc" ||
    base.startsWith(".env.") ||
    base.endsWith(".env")
  );
}

/**
 * Why writing `out` would clobber a file the generator does not own, or
 * undefined when it is safe: an env file, directly or through a symlink
 * (including a dangling one), a hardlinked file, whose content is shared
 * with another name that no path resolution can see, or a directory, which
 * cannot be written at all.
 */
function outputConflict(cwd: string, out: string): "env" | "hardlink" | "directory" | "symlink" | undefined {
  const path = resolve(cwd, out);
  let target: string;
  try {
    target = realTarget(path);
  } catch {
    // The chain could not be followed to the end: refuse, since the write
    // would land on a file this check never saw.
    return "symlink";
  }
  if (isEnvOutput(path) || isEnvOutput(target)) return "env";
  try {
    const stat = statSync(path);
    // A directory always has at least two links (`.` and `..`), so the
    // hardlink check would misreport it: it is simply not a file.
    if (stat.isDirectory()) return "directory";
    if (stat.nlink > 1) return "hardlink";
  } catch {
    // Missing file: nothing is shared yet.
  }
  return undefined;
}

/**
 * Write generated content, print it for `-o -` (the init convention), or
 * verify it with `--check`. Returns the process exit code.
 */
function emitGenerated(
  cmd: string,
  cwd: string,
  out: string,
  content: string,
  check: boolean,
): number {
  if (check) {
    if (out === "-") throw new Error("--check cannot be combined with -o -");
    const path = resolve(cwd, out);
    let existing: string;
    try {
      existing = readFileSync(path, "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") {
        console.error(`missing ${out}`);
        return 1;
      }
      throw new Error(`${out}: cannot read file (${(error as Error).message})`);
    }
    if (existing === content) {
      console.log(`ok  ${out} is up to date`);
      return 0;
    }
    console.error(`stale  ${out} (run: envsentinel ${cmd})`);
    return 1;
  }
  if (out === "-") {
    // console.log adds the final newline back; no "wrote" line for stdout.
    console.log(content.replace(/\n$/, ""));
    return 0;
  }
  const conflict = outputConflict(cwd, out);
  if (conflict === "env") {
    throw new Error(`refusing to overwrite the env file ${out} (choose another output path)`);
  }
  if (conflict === "hardlink") {
    throw new Error(
      `refusing to overwrite ${out}: it is hardlinked to another file (choose another output path)`,
    );
  }
  if (conflict === "directory") {
    throw new Error(`refusing to overwrite ${out}: it is a directory (choose another output path)`);
  }
  if (conflict === "symlink") {
    throw new Error(
      `refusing to overwrite ${out}: its symlink chain is too long to resolve (choose another output path)`,
    );
  }
  writeOutput(cwd, out, content);
  console.log(`wrote ${out}`);
  return 0;
}

interface CheckOptions {
  schema?: string;
  env: string;
  strict: boolean;
  strictFile: boolean;
  expand: boolean;
  fix: boolean;
}

interface CheckReport {
  ok: boolean;
  env: string;
  variables: number;
  issues: Issue[];
  fixed?: string[];
}

function checkProject(cwd: string, options: CheckOptions): { report: CheckReport; fixedLine?: string } {
  const { schema } = loadSchema(cwd, options.schema);
  const { entries, skipped } = loadEnvDocument(cwd, options.env);
  // Object.fromEntries defines own properties: a key named "__proto__" is kept.
  // A later assignment for the same key wins; duplicates are reported below.
  let fileEnv: Record<string, string> = Object.fromEntries(
    entries.map((entry) => [entry.key, entry.value]),
  );
  const fixed: string[] = [];
  let fixedLine: string | undefined;
  if (options.fix) {
    const defaults: Array<[string, string]> = [];
    for (const [key, field] of Object.entries(schema.fields)) {
      if (!Object.hasOwn(fileEnv, key) && field.default !== undefined && field.default !== "") {
        defaults.push([key, field.default]);
      }
    }
    if (defaults.length > 0) {
      const path = resolve(cwd, options.env);
      let existing = "";
      try {
        existing = readFileSync(path, "utf8");
      } catch (error) {
        // Only a missing file means "start from scratch". An existing file
        // that cannot be read must never be replaced with defaults.
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
          throw new Error(`${options.env}: cannot read env file (${(error as Error).message})`);
        }
      }
      if (existing && !existing.endsWith("\n")) existing += "\n";
      const block = defaults
        .map(([key, value]) => `${key}=${formatEnvValue(value)}`)
        .join("\n");
      const next = `${existing}${block}\n`;
      // Verify the append before writing: an unterminated quoted value at the
      // end of the file would swallow the defaults into that value, silently
      // changing it and reporting a key that was never really assigned.
      const reparsed = parseEnv(next);
      for (const [key, value] of defaults) {
        if (reparsed[key] !== value) {
          throw new Error(
            `${options.env}: cannot append defaults: the file ends inside an unterminated quoted value`,
          );
        }
      }
      try {
        writeFileSync(path, next);
      } catch (error) {
        throw new Error(`${options.env}: cannot write env file (${(error as Error).message})`);
      }
      for (const [key, value] of defaults) setOwn(fileEnv, key, value);
      fixed.push(...defaults.map(([key]) => key));
      fixedLine = `fixed  ${fixed.join(", ")}`;
    }
  }
  // --expand resolves $NAME / ${NAME} before validation, the way dotenv-expand
  // or a shell would. Opt-in: check does not load dotenv. --strict-file means
  // "never consult process.env", so it also hides it from references.
  let expandIssues: Issue[] = [];
  if (options.expand) {
    const expanded = expandEnv(fileEnv, {
      fallback: options.strictFile ? undefined : process.env,
    });
    fileEnv = expanded.env;
    expandIssues = expanded.issues;
  }
  const merged: Record<string, string | undefined> = { ...fileEnv };
  if (!options.strictFile) {
    for (const key of Object.keys(schema.fields)) {
      if (!Object.hasOwn(merged, key)) {
        const fromProcess = ownValue(process.env, key);
        if (fromProcess !== undefined) setOwn(merged, key, fromProcess);
      }
    }
  }
  // The last assignment wins when a key repeats, so that is the line to report.
  const lines = new Map<string, number>();
  for (const entry of entries) {
    if (entry.line !== undefined) lines.set(entry.key, entry.line);
  }
  const withLine = (issue: Issue): Issue => {
    const line = lines.get(issue.key);
    return line === undefined ? issue : { ...issue, line };
  };
  const result = validateEnv(merged, schema);
  const duplicates: Issue[] = duplicateKeys(entries).map(({ key, count }) => ({
    key,
    message: `duplicate assignment (${count} occurrences; the last one wins)`,
    severity: "warning",
  }));
  // Lines the parser could not read are never silently dropped: a typo in a
  // key name would otherwise just look like a missing variable.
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
  const strictFailed = options.strict && warnings.length > 0;
  const report: CheckReport = {
    ok: result.ok && !strictFailed,
    env: options.env,
    variables: Object.keys(result.values).length,
    issues: [
      ...expandIssues.map(withLine),
      ...result.issues.map(withLine),
      ...duplicates.map(withLine),
      ...unreadable,
      ...(strictFailed
        ? [{ key: "--strict", message: "warnings are not allowed", severity: "error" as const }]
        : []),
    ],
  };
  if (options.fix) report.fixed = fixed;
  return { report, fixedLine };
}

function printCheck(report: CheckReport, fixedLine?: string): void {
  if (fixedLine) console.log(fixedLine);
  for (const issue of report.issues) {
    const tag = issue.severity === "error" ? "error" : "warn ";
    console.error(`${tag}  ${issue.key}: ${issue.message}`);
  }
  if (report.ok) console.log(`ok  ${report.variables} variables`);
}

/** Workflow-command escaping: the data part of an annotation. */
function escapeAnnotation(value: string): string {
  return value.replaceAll("%", "%25").replaceAll("\r", "%0D").replaceAll("\n", "%0A");
}

/** Workflow-command escaping: property values also escape `:` and `,`. */
function escapeAnnotationProperty(value: string): string {
  return escapeAnnotation(value).replaceAll(":", "%3A").replaceAll(",", "%2C");
}

/**
 * `--github`: print GitHub Actions workflow commands instead of the human
 * report, so errors show up inline on the PR diff. `file` is the env file
 * relative to the workspace root.
 */
function printAnnotations(report: CheckReport, file: string): void {
  const fileProperty = `file=${escapeAnnotationProperty(file)}`;
  for (const issue of report.issues) {
    const level = issue.severity === "error" ? "error" : "warning";
    const line = issue.line !== undefined ? `,line=${issue.line}` : "";
    console.log(
      `::${level} ${fileProperty}${line},title=envsentinel::${escapeAnnotation(`${issue.key}: ${issue.message}`)}`,
    );
  }
  for (const key of report.fixed ?? []) {
    console.log(`::notice ${fileProperty},title=envsentinel::fixed ${escapeAnnotation(key)}`);
  }
}

/**
 * One finding per file, kind, and line fingerprint. Across a file's history
 * the same secret line repeats; the first kept occurrence (history is scanned
 * oldest first) carries the commit where it first appears.
 */
function uniqueLeaks(leaks: FingerprintedLeak[]): FingerprintedLeak[] {
  const seen = new Set<string>();
  return leaks.filter((leak) => {
    const id = `${leak.file}\u0000${leak.kind}\u0000${leak.fingerprint}`;
    if (seen.has(id)) return false;
    seen.add(id);
    return true;
  });
}

/**
 * One line per doctor check: ok/skipped on stdout, warn/error on stderr (the
 * same split as printCheck), with indented hints under the check they belong
 * to and a final summary.
 */
/**
 * `doctor --github`: one workflow command per failing check, so the hints show
 * up on the pull request instead of a log nobody reads. Values are never part
 * of a check message, so nothing secret can reach an annotation.
 */
function printDoctorAnnotations(report: DoctorReport, label?: string): void {
  const scope = label ? `${label}: ` : "";
  for (const check of report.checks) {
    if (check.status !== "error" && check.status !== "warn") continue;
    const level = check.status === "error" ? "error" : "warning";
    const details = check.details?.length ? `\n${check.details.join("\n")}` : "";
    console.log(
      `::${level} title=envsentinel (${check.id})::${escapeAnnotation(`${scope}${check.message}${details}`)}`,
    );
  }
}

function printDoctor(report: DoctorReport): void {
  const width = Math.max(4, ...report.checks.map((check) => check.id.length));
  const indent = " ".repeat(10 + width);
  for (const check of report.checks) {
    const print = check.status === "ok" || check.status === "skipped" ? console.log : console.error;
    print(`${check.status.padEnd(7)} ${check.id.padEnd(width)}  ${check.message}`);
    for (const detail of check.details ?? []) print(`${indent}${detail}`);
  }
  const errors = report.checks.filter((check) => check.status === "error").length;
  const warnings = report.checks.filter((check) => check.status === "warn").length;
  if (errors === 0 && warnings === 0) {
    console.log("ok  project looks healthy");
    return;
  }
  const summary = [
    errors > 0 ? `${errors} error${errors === 1 ? "" : "s"}` : "",
    warnings > 0 ? `${warnings} warning${warnings === 1 ? "" : "s"}` : "",
  ]
    .filter(Boolean)
    .join(", ");
  if (report.ok) console.log(`ok  ${summary}`);
  else console.error(`error  ${summary}`);
}

/** Output path: `-o` and `--out` are aliases, so giving both is ambiguous. */
function outFlag(flag: (name: string, fallback?: string) => string | undefined): string | undefined {
  const short = flag("-o");
  const long = flag("--out");
  if (short !== undefined && long !== undefined) throw new Error("choose one of -o or --out");
  return short ?? long;
}

function checkOptions(flag: (name: string, fallback?: string) => string | undefined, has: (name: string) => boolean): CheckOptions {
  return {
    schema: flag("--schema"),
    env: flag("--env", ".env") as string,
    strict: has("--strict"),
    strictFile: has("--strict-file"),
    expand: has("--expand"),
    fix: has("--fix"),
  };
}

function doctorOptions(
  flag: (name: string, fallback?: string) => string | undefined,
  has: (name: string) => boolean,
): DoctorOptions {
  return {
    schema: flag("--schema"),
    env: flag("--env"),
    example: flag("--example"),
    types: flag("--types"),
    scan: has("--scan"),
    strict: has("--strict"),
  };
}

type CheckFormat = "human" | "json" | "github";

function runWorkspaceCheck(cwd: string, options: CheckOptions, format: CheckFormat): number {
  const workspace = loadWorkspace(cwd);
  const packages: Array<Record<string, unknown>> = [];
  let failed = false;
  for (const pkg of workspace.packages) {
    const label = relative(cwd, pkg) || ".";
    try {
      const { report, fixedLine } = checkProject(pkg, options);
      if (!report.ok) failed = true;
      if (format === "json") {
        packages.push({ package: label, ...report });
      } else if (format === "github") {
        printAnnotations(report, relative(cwd, resolve(pkg, options.env)));
      } else {
        console.log(`# ${label}`);
        printCheck(report, fixedLine);
      }
    } catch (error) {
      failed = true;
      const message = (error as Error).message;
      if (format === "json") packages.push({ package: label, ok: false, error: message });
      else if (format === "github") {
        console.log(`::error title=envsentinel::${escapeAnnotation(`${label}: ${message}`)}`);
      } else console.error(`error  ${label}: ${message}`);
    }
  }
  if (format === "json") console.log(JSON.stringify({ ok: !failed, packages }, null, 2));
  return failed ? 1 : 0;
}

function runWorkspaceCommand(cwd: string, argv: string[]): number {
  const workspace = loadWorkspace(cwd);
  let failed = false;
  for (const pkg of workspace.packages) {
    console.log(`# ${relative(cwd, pkg) || "."}`);
    if (run(argv, pkg) !== 0) failed = true;
  }
  return failed ? 1 : 0;
}

interface DiffReport {
  ok: boolean;
  example: string;
  env: string;
  missing: string[];
  extra: string[];
}

function diffProject(cwd: string, exampleName: string, envName: string): DiffReport {
  const examplePath = resolve(cwd, exampleName);
  if (!existsSync(examplePath)) throw new Error(`missing ${exampleName}`);
  const example = parseEnv(readTextFile(examplePath, exampleName));
  const envPath = resolve(cwd, envName);
  const env = existsSync(envPath) ? parseEnv(readTextFile(envPath, envName)) : {};
  const { missing, extra } = diffExample(Object.keys(example), Object.keys(env));
  return { ok: missing.length === 0, example: exampleName, env: envName, missing, extra };
}

function printDiff(report: DiffReport): number {
  for (const key of report.missing) console.error(`missing  ${key}`);
  for (const key of report.extra) console.error(`extra    ${key}`);
  if (report.missing.length === 0 && report.extra.length === 0) {
    console.log("ok  env matches example");
  }
  return report.ok ? 0 : 1;
}

function runWorkspaceDiff(cwd: string, exampleName: string, envName: string, json: boolean): number {
  const workspace = loadWorkspace(cwd);
  const packages: Array<Record<string, unknown>> = [];
  let failed = false;
  for (const pkg of workspace.packages) {
    const label = relative(cwd, pkg) || ".";
    try {
      const report = diffProject(pkg, exampleName, envName);
      if (!report.ok) failed = true;
      if (json) {
        packages.push({ package: label, ...report });
      } else {
        console.log(`# ${label}`);
        printDiff(report);
      }
    } catch (error) {
      failed = true;
      const message = (error as Error).message;
      if (json) packages.push({ package: label, ok: false, error: message });
      else console.error(`error  ${label}: ${message}`);
    }
  }
  if (json) console.log(JSON.stringify({ ok: !failed, packages }, null, 2));
  return failed ? 1 : 0;
}

function runWorkspaceDoctor(cwd: string, options: DoctorOptions, format: CheckFormat): number {
  const workspace = loadWorkspace(cwd);
  const packages: Array<Record<string, unknown>> = [];
  let failed = false;
  for (const pkg of workspace.packages) {
    const label = relative(cwd, pkg) || ".";
    const report = runDoctor(pkg, options);
    if (!report.ok) failed = true;
    if (format === "json") {
      packages.push({ package: label, ...report });
    } else if (format === "github") {
      printDoctorAnnotations(report, label);
    } else {
      console.log(`# ${label}`);
      printDoctor(report);
    }
  }
  if (format === "json") console.log(JSON.stringify({ ok: !failed, packages }, null, 2));
  return failed ? 1 : 0;
}

interface FlagSpec {
  /** Flags that consume the next argument as their value. */
  values: string[];
  /** Flags that stand alone. */
  booleans: string[];
  /** Value flags that may be given more than once (the rest are single). */
  repeatable?: string[];
}

/**
 * Every subcommand declares the flags it accepts. Anything else is an error:
 * a typo in `--strict-file` must not silently run without it.
 */
const COMMAND_FLAGS: Record<string, FlagSpec> = {
  check: {
    values: ["--schema", "--env"],
    booleans: ["--strict", "--strict-file", "--expand", "--fix", "--json", "--github", "--workspace"],
  },
  scan: {
    values: ["--baseline", "--write-baseline", "--exclude", "--since", "--depth"],
    booleans: ["--json", "--sarif", "--github", "--workspace", "--staged", "--entropy", "--history"],
    repeatable: ["--exclude"],
  },
  example: { values: ["--schema", "-o", "--out"], booleans: ["--check", "--workspace"] },
  types: { values: ["--schema", "-o", "--out"], booleans: ["--check", "--workspace"] },
  diff: { values: ["--example", "--env"], booleans: ["--workspace", "--json"] },
  init: { values: ["--env", "-o", "--out"], booleans: ["--force"] },
  doctor: {
    values: ["--schema", "--env", "--example", "--types"],
    booleans: ["--json", "--github", "--scan", "--strict", "--workspace"],
  },
  hook: { values: [], booleans: [] },
};

interface ParsedArgv {
  flags: Map<string, string | true>;
  /** Every value of a repeatable value flag, in command-line order. */
  repeated: Map<string, string[]>;
  positionals: string[];
}

function parseArgv(argv: string[], spec: FlagSpec): ParsedArgv {
  const values = new Set(spec.values);
  const booleans = new Set(spec.booleans);
  const repeatable = new Set(spec.repeatable ?? []);
  const flags = new Map<string, string | true>();
  const repeated = new Map<string, string[]>();
  const setValue = (name: string, value: string): void => {
    // A single-value flag given twice used to keep the last value silently:
    // `--env .env --env .env.local` would read only one file. Fail instead.
    if (flags.has(name) && !repeatable.has(name)) {
      throw new Error(`option ${name} given more than once (it takes a single value)`);
    }
    flags.set(name, value);
    const list = repeated.get(name) ?? [];
    list.push(value);
    repeated.set(name, list);
  };
  const positionals: string[] = [];
  for (let i = 1; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--") {
      // Everything after `--` is a positional, even if it looks like a flag.
      positionals.push(...argv.slice(i + 1));
      break;
    }
    if (arg === "-" || !arg.startsWith("-")) {
      positionals.push(arg);
      continue;
    }
    const eq = arg.indexOf("=");
    const name = eq > 0 ? arg.slice(0, eq) : arg;
    const inline = eq > 0 ? arg.slice(eq + 1) : undefined;
    if (values.has(name)) {
      if (inline !== undefined) {
        if (!inline) throw new Error(`missing value for ${name}`);
        setValue(name, inline);
        continue;
      }
      const next = argv[i + 1];
      // A following flag means the value was forgotten. Keep a lone "-" as a
      // literal value so it can still be passed as a path.
      if (next === undefined || (next.startsWith("-") && next !== "-")) {
        throw new Error(`missing value for ${name}`);
      }
      setValue(name, next);
      i += 1;
      continue;
    }
    if (booleans.has(name)) {
      if (inline !== undefined) throw new Error(`option ${name} does not take a value`);
      flags.set(name, true);
      continue;
    }
    throw new Error(`unknown option: ${name} (see --help)`);
  }
  return { flags, repeated, positionals };
}

/**
 * Whether -h/--help is an option here, before a `--` terminator. A value flag
 * consumes the next token, so `--env -h` asks for an env file named "-h", not
 * for help (the missing value is reported by the parser).
 */
function wantsHelp(argv: string[], spec?: FlagSpec): boolean {
  const values = new Set(spec?.values ?? []);
  for (let i = 1; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--") return false;
    if (arg === "-h" || arg === "--help") return true;
    const eq = arg.indexOf("=");
    // `--flag=value` carries its own value; `--flag value` consumes the next.
    if (eq < 0 && values.has(arg)) i += 1;
  }
  return false;
}

function argvFromParsed(cmd: string, parsed: ParsedArgv, drop?: string): string[] {
  const out = [cmd];
  for (const [name, value] of parsed.flags) {
    if (name === drop) continue;
    out.push(name);
    if (value !== true) out.push(value);
  }
  out.push(...parsed.positionals);
  return out;
}

export function run(argv: string[], cwd = process.cwd()): number {
  const cmd = argv[0];
  if (!cmd || cmd === "-h" || cmd === "--help") {
    console.log(help());
    return 0;
  }
  if (cmd === "-v" || cmd === "--version") {
    console.log(packageVersion());
    return 0;
  }
  if (cmd === "mcp") {
    if (argv.includes("-h") || argv.includes("--help")) {
      console.log(mcpHelp());
      return 0;
    }
    console.error("envsentinel mcp is a stdio server; run it directly as `envsentinel mcp`.");
    return 1;
  }

  try {
    // Own properties only: `constructor` or `toString` must read as unknown
    // commands, not as Object's inherited members.
    const spec = Object.hasOwn(COMMAND_FLAGS, cmd) ? COMMAND_FLAGS[cmd] : undefined;
    if (wantsHelp(argv, spec)) {
      console.log(help());
      return 0;
    }

    if (!spec) {
      console.error(cmd.startsWith("-") ? `unknown option: ${cmd} (see --help)` : `unknown command: ${cmd}`);
      return 1;
    }
    const parsed = parseArgv(argv, spec);
    const flag = (name: string, fallback?: string): string | undefined =>
      (parsed.flags.get(name) as string | undefined) ?? fallback;
    const has = (name: string): boolean => parsed.flags.has(name);
    const all = (name: string): string[] => parsed.repeated.get(name) ?? [];

    // Only scan takes a positional target and hook a subcommand; reject stray
    // arguments everywhere else instead of silently ignoring them.
    if (cmd === "hook") {
      const sub = parsed.positionals[0];
      if (parsed.positionals.length > 1) throw new Error(`unexpected argument: ${parsed.positionals[1]}`);
      if (sub !== undefined && sub !== "install" && sub !== "uninstall" && sub !== "status") {
        throw new Error(`unknown hook command: ${sub} (expected install, uninstall, or status)`);
      }
    } else if (cmd !== "scan" && parsed.positionals.length > 0) {
      throw new Error(`unexpected argument: ${parsed.positionals[0]}`);
    }

    if ((cmd === "check" || cmd === "doctor") && has("--json") && has("--github")) {
      throw new Error("choose one of --json or --github");
    }

    if (has("--workspace")) {
      if (cmd === "check") {
        const format: CheckFormat = has("--json") ? "json" : has("--github") ? "github" : "human";
        return runWorkspaceCheck(cwd, checkOptions(flag, has), format);
      }
      if (cmd === "diff") {
        return runWorkspaceDiff(
          cwd,
          flag("--example", ".env.example") as string,
          flag("--env", ".env") as string,
          has("--json"),
        );
      }
      if (cmd === "example" || cmd === "types") {
        // One package generates one file; concatenating them on stdout would
        // silently produce a file that is valid for no package.
        const out = outFlag(flag);
        if (out === "-") {
          throw new Error(`--workspace cannot be combined with -o - (${cmd} writes one file per package)`);
        }
        // The output path resolves inside each package. A shared path would be
        // written once per package and only the last package's file would
        // remain, so it is refused instead of silently losing all but one.
        if (out !== undefined && (isAbsolute(out) || out.split(/[\\/]/).includes(".."))) {
          throw new Error(
            `--workspace resolves -o inside each package; use a relative path without ".." (got "${out}")`,
          );
        }
        return runWorkspaceCommand(cwd, argvFromParsed(cmd, parsed, "--workspace"));
      }
      if (cmd === "doctor") {
        const format: CheckFormat = has("--json") ? "json" : has("--github") ? "github" : "human";
        return runWorkspaceDoctor(cwd, doctorOptions(flag, has), format);
      }
      throw new Error(`--workspace is not supported for ${cmd}`);
    }

    if (cmd === "check") {
      const { report, fixedLine } = checkProject(cwd, checkOptions(flag, has));
      if (has("--json")) {
        console.log(JSON.stringify(report, null, 2));
        return report.ok ? 0 : 1;
      }
      if (has("--github")) {
        printAnnotations(report, flag("--env", ".env") as string);
        return report.ok ? 0 : 1;
      }
      printCheck(report, fixedLine);
      return report.ok ? 0 : 1;
    }

    if (cmd === "scan") {
      if (parsed.positionals.length > 1) {
        throw new Error(`unexpected argument: ${parsed.positionals[1]}`);
      }
      const json = has("--json");
      const sarif = has("--sarif");
      const github = has("--github");
      if (json && sarif) throw new Error("choose one of --json or --sarif");
      if (github && (json || sarif)) {
        throw new Error("choose one of --json, --sarif, or --github");
      }
      const baselineName = flag("--baseline");
      const writeBaselineName = flag("--write-baseline");
      if (baselineName !== undefined && writeBaselineName !== undefined) {
        throw new Error("choose one of --baseline or --write-baseline");
      }
      if (writeBaselineName !== undefined && (json || sarif || github)) {
        throw new Error("--write-baseline cannot be combined with --json, --sarif, or --github");
      }
      if (writeBaselineName !== undefined && writeBaselineName !== "-") {
        const conflict = outputConflict(cwd, writeBaselineName);
        if (conflict === "env") {
          throw new Error(
            `refusing to overwrite the env file ${writeBaselineName} (choose another --write-baseline path)`,
          );
        }
        if (conflict === "hardlink") {
          throw new Error(
            `refusing to overwrite ${writeBaselineName}: it is hardlinked to another file (choose another --write-baseline path)`,
          );
        }
        if (conflict === "directory") {
          throw new Error(
            `refusing to overwrite ${writeBaselineName}: it is a directory (choose another --write-baseline path)`,
          );
        }
        if (conflict === "symlink") {
          throw new Error(
            `refusing to overwrite ${writeBaselineName}: its symlink chain is too long to resolve (choose another --write-baseline path)`,
          );
        }
      }
      let baseline: Baseline | undefined;
      if (baselineName !== undefined) {
        const baselinePath = resolve(cwd, baselineName);
        if (!existsSync(baselinePath)) throw new Error(`baseline not found: ${baselineName}`);
        baseline = loadBaseline(baselinePath, baselineName);
      }
      const positional = parsed.positionals[0];
      // `-` reads stdin, like cat or grep; a real file named `-` is ./-
      const stdin = positional === "-";
      const staged = has("--staged");
      const since = flag("--since");
      const history = has("--history");
      const depthRaw = flag("--depth");
      if (depthRaw !== undefined && !history) {
        throw new Error("--depth requires --history");
      }
      let depth: number | "all" = 100;
      if (depthRaw === "all") depth = "all";
      else if (depthRaw !== undefined) {
        const parsedDepth = Number(depthRaw);
        // A plain integer git can read back: no "1e+21", no leading "-".
        if (!/^\d+$/.test(depthRaw) || !Number.isSafeInteger(parsedDepth) || parsedDepth < 1) {
          throw new Error(`invalid --depth: ${depthRaw} (expected a positive integer or "all")`);
        }
        depth = parsedDepth;
      }
      if (staged && since !== undefined) {
        throw new Error("choose one of --staged or --since");
      }
      if (history && staged) {
        throw new Error("choose one of --staged or --history");
      }
      if (history && since !== undefined) {
        throw new Error("choose one of --since or --history");
      }
      if (staged && parsed.positionals.length > 0) {
        throw new Error("--staged cannot be combined with a scan target");
      }
      if (since !== undefined && parsed.positionals.length > 0) {
        throw new Error("--since cannot be combined with a scan target");
      }
      if (history && parsed.positionals.length > 0) {
        throw new Error("--history cannot be combined with a scan target");
      }
      const excludes = all("--exclude").map((path) => resolve(cwd, path));
      if (stdin && excludes.length > 0) {
        throw new Error("scan - cannot be combined with --exclude");
      }
      const target = resolve(cwd, positional ?? ".");
      if (!stdin && !staged && since === undefined && !history && !existsSync(target)) {
        console.error(`scan target not found: ${positional ?? "."}`);
        return 1;
      }
      const stat = stdin || staged || since !== undefined || history ? undefined : statSync(target);
      if (stat && !stat.isDirectory() && !stat.isFile()) {
        // Reading a FIFO, socket, or device can block forever.
        console.error(`scan target is not a file or directory: ${positional ?? "."}`);
        return 1;
      }
      const explicitFile = stat?.isFile() ?? false;
      // A committed .envsentinelignore at the scan root keeps CI, hooks, and
      // the MCP server on the same skip list. An explicitly named file is
      // always scanned.
      const ignoreBase = stdin
        ? undefined
        : staged || since !== undefined || history
          ? cwd
          : stat?.isDirectory()
            ? target
            : undefined;
      const ignoreRules = ignoreBase === undefined ? undefined : loadIgnoreRules(ignoreBase);
      const entropy = has("--entropy");
      let scanned = 0;
      const leaks: FingerprintedLeak[] = [];
      const scanSource = (label: string, source: string, commit?: string): void => {
        // Count what was actually read: an unreadable file in the tree is not
        // a scanned file, matching the MCP tool's accounting.
        scanned += 1;
        const found = scanTextWithFingerprints(label, source, { entropy });
        leaks.push(...(commit === undefined ? found : found.map((leak) => ({ ...leak, commit }))));
      };
      if (stdin) {
        scanSource("<stdin>", readStdin());
      } else if (staged) {
        for (const file of stagedScanFiles(cwd)) {
          if (isExcludedPath(file.path, excludes) || isIgnoredPath(file.path, ignoreRules)) continue;
          if (!isScannableFile(basename(file.path))) continue;
          scanSource(relative(cwd, file.path) || file.path, file.source);
        }
      } else if (since !== undefined) {
        // Unlike --staged, the content comes from the working tree.
        for (const file of changedScanFiles(cwd, since)) {
          if (isExcludedPath(file, excludes) || isIgnoredPath(file, ignoreRules)) continue;
          if (!isScannableFile(basename(file))) continue;
          // A changed path can be a symlink (the tree walker skips those) or a
          // FIFO: reading it would leave the repository or block forever.
          try {
            if (!lstatSync(file).isFile()) continue;
          } catch {
            continue;
          }
          let source = "";
          try {
            source = readFileSync(file, "utf8");
          } catch {
            continue;
          }
          scanSource(relative(cwd, file) || file, source);
        }
      } else if (history) {
        const files = historyScanFiles(
          cwd,
          depth,
          (file) => !isExcludedPath(file, excludes) && !isIgnoredPath(file, ignoreRules),
        );
        for (const file of files) {
          scanSource(relative(cwd, file.path) || file.path, file.source, file.commit);
        }
      } else {
        const files = (
          stat?.isDirectory() ? walkScanFiles(target) : [target]
        ).filter(
          (file) => !isExcludedPath(file, excludes) && !isIgnoredPath(file, ignoreRules),
        );
        if (explicitFile && files.length === 0) {
          console.error(`scan target is excluded: ${positional ?? "."}`);
          return 1;
        }
        for (const file of files) {
          let source = "";
          try {
            source = readFileSync(file, "utf8");
          } catch (error) {
            // A file the user named explicitly must not look like a clean scan.
            if (explicitFile) {
              console.error(`${positional ?? file}: cannot read file (${(error as Error).message})`);
              return 1;
            }
            continue;
          }
          scanSource(relative(cwd, file) || file, source);
        }
      }
      // History revisits the same file many times; one finding per file, kind,
      // and line content (the fingerprint) keeps the report and the baseline
      // readable. The first occurrence is the oldest scanned commit.
      const findings = history ? uniqueLeaks(leaks) : leaks;
      if (writeBaselineName !== undefined) {
        const content = `${JSON.stringify(baselineFromLeaks(findings), null, 2)}\n`;
        if (writeBaselineName === "-") {
          console.log(content.replace(/\n$/, ""));
          return 0;
        }
        writeOutput(cwd, writeBaselineName, content);
        console.log(`wrote ${writeBaselineName} (${findings.length} finding(s))`);
        return 0;
      }
      const { kept, suppressed } = baseline
        ? applyBaseline(findings, baseline)
        : { kept: findings, suppressed: 0 };
      // --json / --sarif promise one machine-readable object on stdout and
      // nothing on stderr, so the human lines are suppressed for either.
      // --github is the same contract, with workflow commands instead.
      if (github) {
        for (const leak of kept) {
          const at = leak.commit !== undefined ? ` at ${leak.commit.slice(0, 7)}` : "";
          const message = `${leak.kind}${leak.key !== undefined ? ` (${leak.key})` : ""}${at}`;
          console.log(
            `::error file=${escapeAnnotationProperty(leak.file)},line=${leak.line},title=envsentinel::${escapeAnnotation(message)}`,
          );
        }
        return kept.length === 0 ? 0 : 1;
      }
      if (!json && !sarif) {
        for (const leak of kept) {
          const at = leak.commit !== undefined ? `  @${leak.commit.slice(0, 7)}` : "";
          console.error(`secret  ${leak.file}:${leak.line}  ${leak.kind}${leak.key ? `  (${leak.key})` : ""}${at}`);
        }
        if (suppressed > 0) console.error(`baselined  ${suppressed} known finding(s)`);
      }
      if (sarif) {
        console.log(JSON.stringify(sarifFromLeaks(kept, packageVersion()), null, 2));
        return kept.length === 0 ? 0 : 1;
      }
      if (json) {
        // The fingerprint is for baseline matching and stays out of the report,
        // like the value itself.
        const reported = kept.map(({ file, line, kind, key, commit }) => ({
          file,
          line,
          kind,
          ...(key !== undefined ? { key } : {}),
          ...(commit !== undefined ? { commit } : {}),
        }));
        console.log(
          JSON.stringify(
            {
              ok: kept.length === 0,
              filesScanned: scanned,
              leaks: reported,
              ...(baseline ? { baselined: suppressed } : {}),
            },
            null,
            2,
          ),
        );
        return kept.length === 0 ? 0 : 1;
      }
      if (kept.length === 0) {
        console.log(baseline ? "ok  no new secrets found" : "ok  no secrets found");
        return 0;
      }
      return 1;
    }

    if (cmd === "example") {
      const { schema } = loadSchema(cwd, flag("--schema"));
      const out = outFlag(flag) ?? ".env.example";
      return emitGenerated(cmd, cwd, out, exampleFromSchema(schema), has("--check"));
    }

    if (cmd === "types") {
      const { schema } = loadSchema(cwd, flag("--schema"));
      const out = outFlag(flag) ?? "env.d.ts";
      return emitGenerated(cmd, cwd, out, typesFromSchema(schema), has("--check"));
    }

    if (cmd === "diff") {
      const report = diffProject(
        cwd,
        flag("--example", ".env.example") as string,
        flag("--env", ".env") as string,
      );
      if (has("--json")) {
        console.log(JSON.stringify(report, null, 2));
        return report.ok ? 0 : 1;
      }
      return printDiff(report);
    }

    if (cmd === "init") {
      const envName = flag("--env", ".env") as string;
      const envPath = resolve(cwd, envName);
      if (!existsSync(envPath)) {
        console.error(`missing ${envName}`);
        return 1;
      }
      const out = outFlag(flag) ?? "env.schema.json";
      // The schema is inferred from this file; writing it back would replace
      // the env file with JSON and lose every value it holds.
      if (out !== "-" && sameFile(envPath, resolve(cwd, out))) {
        console.error(
          `refusing to overwrite the source env file ${envName} (choose another -o path)`,
        );
        return 1;
      }
      const outConflict = out !== "-" ? outputConflict(cwd, out) : undefined;
      if (outConflict === "env") {
        console.error(`refusing to overwrite the env file ${out} (choose another -o path)`);
        return 1;
      }
      if (outConflict === "hardlink") {
        console.error(
          `refusing to overwrite ${out}: it is hardlinked to another file (choose another -o path)`,
        );
        return 1;
      }
      if (outConflict === "directory") {
        console.error(`refusing to overwrite ${out}: it is a directory (choose another -o path)`);
        return 1;
      }
      if (outConflict === "symlink") {
        console.error(
          `refusing to overwrite ${out}: its symlink chain is too long to resolve (choose another -o path)`,
        );
        return 1;
      }
      const source = readTextFile(envPath, envName);
      const content = `${JSON.stringify(schemaFromEnv(source, defaultSchemaName(cwd)), null, 2)}\n`;
      if (out === "-") {
        console.log(content.replace(/\n$/, ""));
        return 0;
      }
      try {
        // "wx" refuses an existing file without a check-then-write race.
        writeFileSync(resolve(cwd, out), content, { flag: has("--force") ? "w" : "wx" });
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "EEXIST") {
          console.error(`${out} already exists (use --force to overwrite)`);
          return 1;
        }
        console.error(`${out}: cannot write file (${(error as Error).message})`);
        return 1;
      }
      console.log(`wrote ${out}`);
      return 0;
    }

    if (cmd === "doctor") {
      const report = runDoctor(cwd, doctorOptions(flag, has));
      if (has("--json")) console.log(JSON.stringify(report, null, 2));
      else if (has("--github")) printDoctorAnnotations(report);
      else printDoctor(report);
      return report.ok ? 0 : 1;
    }

    if (cmd === "hook") {
      const sub = parsed.positionals[0] ?? "status";
      const label = (path: string): string => relative(cwd, path) || path;
      if (sub === "install") {
        const result = installHook(cwd);
        const verb = result.action === "created" ? "installed" : result.action === "updated" ? "updated" : "already installed";
        console.log(`pre-commit hook ${verb}: ${label(result.path)}`);
        return 0;
      }
      if (sub === "uninstall") {
        const result = uninstallHook(cwd);
        if (!result.removed) {
          console.log(`no envsentinel block in ${label(result.path)}`);
        } else if (result.deleted) {
          console.log(`pre-commit hook removed: ${label(result.path)}`);
        } else {
          console.log(`envsentinel block removed from ${label(result.path)}`);
        }
        return 0;
      }
      const status = hookStatus(cwd);
      console.log(`pre-commit hook ${status.installed ? "installed" : "not installed"}: ${label(status.path)}`);
      if (!status.installed) console.log("run `envsentinel hook install` to add it");
      return 0;
    }

    console.error(`unknown command: ${cmd}`);
    return 1;
  } catch (error) {
    console.error((error as Error).message);
    return 1;
  }
}

function startMcp(): void {
  import("./mcp.js")
    .then(({ runMcpServer }) => {
      runMcpServer();
    })
    .catch((error: unknown) => {
      const message = error instanceof Error ? error.message : String(error);
      console.error(`envsentinel mcp: ${message}`);
      console.error(
        "Install the optional MCP dependencies with: npm install @modelcontextprotocol/server zod",
      );
      process.exitCode = 1;
    });
}

if (invokedDirectly(import.meta.url)) {
  const argv = process.argv.slice(2);
  if (argv[0] === "mcp" && !argv.includes("-h") && !argv.includes("--help")) {
    const rest = argv.slice(1);
    if (rest.length > 0) {
      console.error(`envsentinel mcp: unexpected argument(s): ${rest.join(" ")}`);
      process.exitCode = 1;
    } else {
      startMcp();
    }
  } else {
    process.exitCode = run(argv);
  }
}
