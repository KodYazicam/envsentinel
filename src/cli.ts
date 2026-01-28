#!/usr/bin/env node
import { existsSync, readFileSync, writeFileSync, statSync } from "node:fs";
import { resolve, relative } from "node:path";
import { formatEnvValue, parseEnv } from "./parse.js";
import { validateEnv, exampleFromSchema, typesFromSchema, type Issue } from "./schema.js";
import { scanText, diffExample } from "./scan.js";
import { loadSchema, loadEnvFile, readTextFile, walkScanFiles } from "./project.js";
import { loadWorkspace } from "./workspace.js";
import { invokedDirectly } from "./main.js";
import { packageVersion } from "./version.js";

function help(): string {
  return `
envsentinel — validate env files, scan secrets, generate types

One JSON schema drives five commands: check, scan, example, types, diff.
Nothing is uploaded. There is no cloud.

Usage:
  envsentinel check [--schema file] [--env file] [--strict] [--strict-file] [--fix] [--json] [--workspace]
  envsentinel scan [dir] [--json]
  envsentinel example [--schema file] [-o .env.example] [--workspace]
  envsentinel types [--schema file] [-o env.d.ts] [--workspace]
  envsentinel diff [--example .env.example] [--env .env] [--workspace]
  envsentinel mcp

MCP:
  envsentinel mcp starts a stdio Model Context Protocol server for AI agents.
  Tools: validate_env, scan_secrets, generate_example, generate_types, diff_env.

Default schema: env.schema.json  (or envsentinel.schema.json)
Default env:    .env

check:
  Reads --env, then fills missing schema keys from process.env unless
  --strict-file is set. Unknown keys in the file are warnings unless
  --strict is set (then they fail the run). Empty values fall back to
  the field default when one is declared. --fix appends missing keys
  that have a default to the env file (creating it if needed) before
  validating; only key names are reported. --json prints a machine-
  readable report (issues and counts only, never values).

scan:
  Walks source-like files and reports AWS / GitHub / GitLab / OpenAI /
  Anthropic / Stripe / Slack / Google / Telegram / npm / Hugging Face /
  DigitalOcean / SendGrid / Shopify / Square / Linear / PEM shapes. Skips
  node_modules, .git, dist, .venv, vendor, lockfiles, and .env.example.
  --json prints one JSON object with the leak list (no secret values).

workspace:
  --workspace runs check, example, types, or diff in every package listed
  in envsentinel.workspace.json at the current directory. Patterns are
  relative directory globs; * matches inside one path segment. Options
  apply per package. check --workspace --json prints one aggregate object.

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
  diff_env          Compare .env with .env.example.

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

interface CheckOptions {
  schema?: string;
  env: string;
  strict: boolean;
  strictFile: boolean;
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
  const fileEnv = loadEnvFile(cwd, options.env);
  const fixed: string[] = [];
  let fixedLine: string | undefined;
  if (options.fix) {
    const defaults: Record<string, string> = {};
    for (const [key, field] of Object.entries(schema.fields)) {
      if (fileEnv[key] === undefined && field.default !== undefined && field.default !== "") {
        defaults[key] = field.default;
      }
    }
    if (Object.keys(defaults).length > 0) {
      const path = resolve(cwd, options.env);
      let existing = "";
      try {
        existing = readFileSync(path, "utf8");
      } catch {
        existing = "";
      }
      if (existing && !existing.endsWith("\n")) existing += "\n";
      const block = Object.entries(defaults)
        .map(([key, value]) => `${key}=${formatEnvValue(value)}`)
        .join("\n");
      try {
        writeFileSync(path, `${existing}${block}\n`);
      } catch (error) {
        throw new Error(`${options.env}: cannot write env file (${(error as Error).message})`);
      }
      Object.assign(fileEnv, defaults);
      fixed.push(...Object.keys(defaults));
      fixedLine = `fixed  ${fixed.join(", ")}`;
    }
  }
  const merged: Record<string, string | undefined> = { ...fileEnv };
  if (!options.strictFile) {
    for (const key of Object.keys(schema.fields)) {
      if (merged[key] === undefined && process.env[key] !== undefined) {
        merged[key] = process.env[key];
      }
    }
  }
  const result = validateEnv(merged, schema);
  const unknown = result.issues.filter((issue) => issue.severity === "warning");
  const strictFailed = options.strict && unknown.length > 0;
  const report: CheckReport = {
    ok: result.ok && !strictFailed,
    env: options.env,
    variables: Object.keys(result.values).length,
    issues: [
      ...result.issues,
      ...(strictFailed
        ? [{ key: "--strict", message: "unknown keys are not allowed", severity: "error" as const }]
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

function checkOptions(flag: (name: string, fallback?: string) => string | undefined, has: (name: string) => boolean): CheckOptions {
  return {
    schema: flag("--schema"),
    env: flag("--env", ".env") as string,
    strict: has("--strict"),
    strictFile: has("--strict-file"),
    fix: has("--fix"),
  };
}

function runWorkspaceCheck(cwd: string, options: CheckOptions, json: boolean): number {
  const workspace = loadWorkspace(cwd);
  const packages: Array<Record<string, unknown>> = [];
  let failed = false;
  for (const pkg of workspace.packages) {
    const label = relative(cwd, pkg) || ".";
    try {
      const { report, fixedLine } = checkProject(pkg, options);
      if (!report.ok) failed = true;
      if (json) {
        packages.push({ package: label, ...report });
      } else {
        console.log(`# ${label}`);
        printCheck(report, fixedLine);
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

function runWorkspaceCommand(cwd: string, argv: string[]): number {
  const workspace = loadWorkspace(cwd);
  const rest = argv.slice(1).filter((arg) => arg !== "--workspace");
  let failed = false;
  for (const pkg of workspace.packages) {
    console.log(`# ${relative(cwd, pkg) || "."}`);
    if (run([argv[0], ...rest], pkg) !== 0) failed = true;
  }
  return failed ? 1 : 0;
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
    if (argv.slice(1).includes("-h") || argv.slice(1).includes("--help")) {
      console.log(help());
      return 0;
    }

    const flag = (name: string, fallback?: string): string | undefined => {
      for (let i = 0; i < argv.length; i += 1) {
        const arg = argv[i];
        if (arg === name) {
          const value = argv[i + 1];
          // A following flag means the value was forgotten. Keep a lone "-" as a
          // literal value so it can still be passed as a path.
          if (value === undefined || (value.startsWith("-") && value !== "-")) {
            throw new Error(`missing value for ${name}`);
          }
          return value;
        }
        if (arg.startsWith(`${name}=`)) {
          const value = arg.slice(name.length + 1);
          if (!value) throw new Error(`missing value for ${name}`);
          return value;
        }
      }
      return fallback;
    };
    const has = (name: string): boolean => argv.includes(name);

    if (has("--workspace")) {
      if (cmd === "check") {
        return runWorkspaceCheck(cwd, checkOptions(flag, has), has("--json"));
      }
      if (cmd === "example" || cmd === "types" || cmd === "diff") {
        return runWorkspaceCommand(cwd, argv);
      }
      throw new Error(`--workspace is not supported for ${cmd}`);
    }

    if (cmd === "check") {
      const { report, fixedLine } = checkProject(cwd, checkOptions(flag, has));
      if (has("--json")) {
        console.log(JSON.stringify(report, null, 2));
        return report.ok ? 0 : 1;
      }
      printCheck(report, fixedLine);
      return report.ok ? 0 : 1;
    }

    if (cmd === "scan") {
      const positional = argv.slice(1).find((arg) => !arg.startsWith("-"));
      const target = resolve(cwd, positional ?? ".");
      if (!existsSync(target)) {
        console.error(`scan target not found: ${positional ?? "."}`);
        return 1;
      }
      const stat = statSync(target);
      if (!stat.isDirectory() && !stat.isFile()) {
        // Reading a FIFO, socket, or device can block forever.
        console.error(`scan target is not a file or directory: ${positional ?? "."}`);
        return 1;
      }
      const explicitFile = stat.isFile();
      const files = stat.isDirectory() ? walkScanFiles(target) : [target];
      const json = has("--json");
      let count = 0;
      const leaks: Array<{ file: string; line: number; kind: string; key?: string }> = [];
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
        const found = scanText(relative(cwd, file) || file, source);
        leaks.push(...found);
        count += found.length;
        // --json promises one machine-readable object instead of the human
        // report; keep stderr quiet so a wrapper can parse stdout safely.
        if (json) continue;
        for (const leak of found) {
          console.error(`secret  ${leak.file}:${leak.line}  ${leak.kind}${leak.key ? `  (${leak.key})` : ""}`);
        }
      }
      if (json) {
        console.log(
          JSON.stringify({ ok: count === 0, filesScanned: files.length, leaks }, null, 2),
        );
        return count === 0 ? 0 : 1;
      }
      if (count === 0) {
        console.log("ok  no secrets found");
        return 0;
      }
      return 1;
    }

    if (cmd === "example") {
      const { schema } = loadSchema(cwd, flag("--schema"));
      const out = flag("-o") ?? flag("--out") ?? ".env.example";
      writeOutput(cwd, out, exampleFromSchema(schema));
      console.log(`wrote ${out}`);
      return 0;
    }

    if (cmd === "types") {
      const { schema } = loadSchema(cwd, flag("--schema"));
      const out = flag("-o") ?? flag("--out") ?? "env.d.ts";
      writeOutput(cwd, out, typesFromSchema(schema));
      console.log(`wrote ${out}`);
      return 0;
    }

    if (cmd === "diff") {
      const exampleName = flag("--example", ".env.example") as string;
      const envName = flag("--env", ".env") as string;
      const examplePath = resolve(cwd, exampleName);
      const envPath = resolve(cwd, envName);
      if (!existsSync(examplePath)) {
        console.error(`missing ${exampleName}`);
        return 1;
      }
      const example = parseEnv(readTextFile(examplePath, exampleName));
      const env = existsSync(envPath) ? parseEnv(readTextFile(envPath, envName)) : {};
      const { missing, extra } = diffExample(Object.keys(example), Object.keys(env));
      for (const key of missing) console.error(`missing  ${key}`);
      for (const key of extra) console.error(`extra    ${key}`);
      if (missing.length === 0 && extra.length === 0) {
        console.log("ok  env matches example");
        return 0;
      }
      return missing.length ? 1 : 0;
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
