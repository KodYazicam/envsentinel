import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { run } from "../src/cli.js";
import { runDoctor, type DoctorCheck, type DoctorReport } from "../src/doctor.js";
import { gitFileState } from "../src/git.js";
import { exampleFromSchema, parseSchema, typesFromSchema } from "../src/schema.js";
import { FAKE_OPENAI_KEY } from "./fixtures.js";

function temp(prefix: string): string {
  return mkdtempSync(join(tmpdir(), `envsentinel-doctor-${prefix}-`));
}

function capture(fn: () => number): { code: number; out: string[]; err: string[] } {
  const out: string[] = [];
  const err: string[] = [];
  const log = console.log;
  const error = console.error;
  console.log = (message?: unknown) => out.push(String(message ?? ""));
  console.error = (message?: unknown) => err.push(String(message ?? ""));
  try {
    return { code: fn(), out, err };
  } finally {
    console.log = log;
    console.error = error;
  }
}

const FIELDS = {
  DATABASE_URL: { type: "url", required: true },
  PORT: { type: "number", default: "3000" },
};

function writeSchema(dir: string, fields: unknown = FIELDS): void {
  writeFileSync(join(dir, "env.schema.json"), JSON.stringify({ name: "doctor-demo", fields }));
}

/** The generated files exactly as `example` and `types` would write them. */
function writeGenerated(dir: string): void {
  const schema = parseSchema(JSON.parse(readFileSync(join(dir, "env.schema.json"), "utf8")));
  writeFileSync(join(dir, ".env.example"), exampleFromSchema(schema));
  writeFileSync(join(dir, "env.d.ts"), typesFromSchema(schema));
}

/** A project where every check passes (outside a git repository). */
function healthyProject(): string {
  const dir = temp("healthy");
  writeSchema(dir);
  writeFileSync(join(dir, ".env"), "DATABASE_URL=postgres://localhost/db\nPORT=3000\n");
  writeGenerated(dir);
  return dir;
}

function check(report: DoctorReport, id: string): DoctorCheck | undefined {
  return report.checks.find((entry) => entry.id === id);
}

describe("doctor checks", () => {
  it("reports a healthy project", () => {
    const dir = healthyProject();
    const report = runDoctor(dir);
    expect(report.ok).toBe(true);
    expect(check(report, "schema")?.status).toBe("ok");
    expect(check(report, "env")?.status).toBe("ok");
    expect(check(report, "validate")?.status).toBe("ok");
    expect(check(report, "validate")?.message).toBe("2 variables valid");
    expect(check(report, "git")?.status).toBe("skipped");
    expect(check(report, "example")?.status).toBe("ok");
    expect(check(report, "types")?.status).toBe("ok");
    // --scan is opt-in.
    expect(check(report, "scan")).toBeUndefined();
  });

  it("fails when the schema is missing or invalid", () => {
    const missing = temp("schema-missing");
    const missingReport = runDoctor(missing);
    expect(missingReport.ok).toBe(false);
    expect(check(missingReport, "schema")?.status).toBe("error");
    expect(check(missingReport, "schema")?.message).toContain("schema not found");
    expect(check(missingReport, "example")?.status).toBe("skipped");

    const invalid = temp("schema-invalid");
    writeFileSync(join(invalid, "env.schema.json"), "{not json");
    const invalidReport = runDoctor(invalid);
    expect(invalidReport.ok).toBe(false);
    expect(check(invalidReport, "schema")?.message).toContain("invalid JSON");
  });

  it("warns about a missing env file and skips validation", () => {
    const dir = temp("env-missing");
    writeSchema(dir);
    writeGenerated(dir);
    const report = runDoctor(dir);
    expect(report.ok).toBe(true);
    expect(check(report, "env")?.status).toBe("warn");
    expect(check(report, "validate")?.status).toBe("skipped");
    // Nothing to check for git or values, but the generated files still rank.
    expect(check(report, "git")).toBeUndefined();
    expect(check(report, "example")?.status).toBe("ok");
  });

  it("reports an unreadable env file", () => {
    const dir = temp("env-dir");
    writeSchema(dir);
    mkdirSync(join(dir, ".env"));
    const report = runDoctor(dir);
    expect(report.ok).toBe(false);
    expect(check(report, "env")?.status).toBe("error");
    expect(check(report, "env")?.message).toContain(".env: cannot read env file");
  });

  it("reports invalid values and unknown keys without printing values", () => {
    const dir = temp("validate");
    writeSchema(dir);
    writeFileSync(join(dir, ".env"), "DATABASE_URL=not-a-url\nEXTRA=super-secret-value\n");
    const report = runDoctor(dir);
    expect(report.ok).toBe(false);
    const validate = check(report, "validate");
    expect(validate?.status).toBe("error");
    expect(validate?.message).toBe("1 error, 1 warning");
    expect(validate?.details).toEqual([
      "DATABASE_URL: not a url",
      "EXTRA: variable is not declared in the schema",
    ]);
    expect(JSON.stringify(report)).not.toContain("super-secret-value");
  });

  it("warns about duplicate assignments", () => {
    const dir = temp("duplicates");
    writeSchema(dir);
    writeFileSync(join(dir, ".env"), "DATABASE_URL=postgres://a/b\nDATABASE_URL=postgres://a/c\nPORT=1\n");
    const validate = check(runDoctor(dir), "validate");
    expect(validate?.status).toBe("warn");
    expect(validate?.details?.[0]).toContain("duplicate assignment (2 occurrences");
  });

  it("warns about unreadable env lines by number and reason", () => {
    const dir = temp("unreadable");
    writeSchema(dir);
    writeFileSync(join(dir, ".env"), "DATABASE_URL=postgres://a/b\nKEY: value\n");
    const env = check(runDoctor(dir), "env");
    expect(env?.status).toBe("warn");
    expect(env?.message).toContain("1 unreadable line");
    expect(env?.details).toEqual(['line 2: not an assignment (no "=")']);
    expect(JSON.stringify(env)).not.toContain("KEY: value");
  });

  it("warns when the example is missing and fails when it is stale", () => {
    const missingDir = temp("example-missing");
    writeSchema(missingDir);
    writeFileSync(join(missingDir, ".env"), "DATABASE_URL=postgres://a/b\n");
    const missing = check(runDoctor(missingDir), "example");
    expect(missing?.status).toBe("warn");
    expect(missing?.details?.[0]).toContain("envsentinel example");

    const staleDir = temp("example-stale");
    writeSchema(staleDir);
    writeFileSync(join(staleDir, ".env"), "DATABASE_URL=postgres://a/b\n");
    writeFileSync(join(staleDir, ".env.example"), "# old\n");
    const stale = check(runDoctor(staleDir), "example");
    expect(stale?.status).toBe("error");
    expect(stale?.message).toBe(".env.example is stale");
  });

  it("reports an unreadable example instead of throwing", () => {
    const dir = temp("example-dir");
    writeSchema(dir);
    writeFileSync(join(dir, ".env"), "DATABASE_URL=postgres://a/b\n");
    mkdirSync(join(dir, ".env.example"));
    const example = check(runDoctor(dir), "example");
    expect(example?.status).toBe("error");
    expect(example?.message).toContain(".env.example: cannot read");
  });

  it("reports a schema whose example constraints cannot be satisfied", () => {
    const dir = temp("example-impossible");
    writeSchema(dir, { URL: { type: "url", maxLength: 5 } });
    writeFileSync(join(dir, ".env"), "URL=https://example.com\n");
    const report = runDoctor(dir);
    expect(report.ok).toBe(false);
    const example = check(report, "example");
    expect(example?.status).toBe("error");
    expect(example?.message).toBe("cannot generate .env.example");
    expect(example?.details?.[0]).toContain("field URL");
    // The other checks still run: one broken generator does not abort doctor.
    expect(check(report, "types")?.status).toBe("skipped");
  });

  it("skips a missing types file and fails on a stale one", () => {
    const dir = temp("types");
    writeSchema(dir);
    writeFileSync(join(dir, ".env"), "DATABASE_URL=postgres://a/b\n");
    expect(check(runDoctor(dir), "types")?.status).toBe("skipped");

    writeFileSync(join(dir, "env.d.ts"), "// old\n");
    const types = check(runDoctor(dir), "types");
    expect(types?.status).toBe("error");
    expect(types?.details?.[0]).toContain("envsentinel types -o env.d.ts");
  });

  it("honours custom file names", () => {
    const dir = temp("custom");
    writeFileSync(join(dir, "custom.schema.json"), JSON.stringify({ fields: FIELDS }));
    writeFileSync(join(dir, "prod.env"), "DATABASE_URL=postgres://a/b\n");
    const schema = parseSchema({ fields: FIELDS });
    writeFileSync(join(dir, ".env.example"), exampleFromSchema(schema));
    writeFileSync(join(dir, "env.d.ts"), typesFromSchema(schema));
    const report = runDoctor(dir, {
      schema: "custom.schema.json",
      env: "prod.env",
      example: ".env.example",
      types: "env.d.ts",
    });
    expect(report.ok).toBe(true);
    expect(check(report, "env")?.message).toContain("prod.env");
  });

  it("strict turns warnings into a failure", () => {
    const dir = temp("strict");
    writeSchema(dir);
    const relaxed = runDoctor(dir);
    expect(relaxed.ok).toBe(true);
    expect(check(relaxed, "env")?.status).toBe("warn");
    expect(runDoctor(dir, { strict: true }).ok).toBe(false);
  });

  it("scans for secrets on request and truncates long detail lists", () => {
    const clean = healthyProject();
    expect(check(runDoctor(clean, { scan: true }), "scan")?.status).toBe("ok");

    const leaky = temp("scan-leak");
    writeSchema(leaky);
    const lines = Array.from({ length: 21 }, (_, i) => `TOKEN_${i}=${FAKE_OPENAI_KEY}`);
    writeFileSync(join(leaky, "leaks.env"), `${lines.join("\n")}\n`);
    const report = runDoctor(leaky, { scan: true });
    expect(report.ok).toBe(false);
    const scan = check(report, "scan");
    expect(scan?.status).toBe("error");
    expect(scan?.message).toBe("21 potential secrets in 1 file");
    expect(scan?.details).toHaveLength(21);
    expect(scan?.details?.at(-1)).toBe("… and 1 more");
  });

  it("honours .envsentinelignore while scanning", () => {
    const dir = temp("scan-ignore");
    writeSchema(dir);
    mkdirSync(join(dir, "fixtures"));
    writeFileSync(join(dir, "fixtures", "leak.env"), `TOKEN=${FAKE_OPENAI_KEY}\n`);
    writeFileSync(join(dir, ".envsentinelignore"), "fixtures\n");
    expect(check(runDoctor(dir, { scan: true }), "scan")?.status).toBe("ok");
  });
});

describe("doctor CLI", () => {
  it("prints one JSON object and keeps stderr quiet", () => {
    const dir = healthyProject();
    const result = capture(() => run(["doctor", "--json"], dir));
    expect(result.code).toBe(0);
    expect(result.err).toEqual([]);
    const report = JSON.parse(result.out.join("\n")) as DoctorReport;
    expect(report.ok).toBe(true);
    expect(report.checks.map((entry) => entry.id)).toContain("validate");
  });

  it("prints human lines with the check id and the summary", () => {
    const dir = temp("human");
    writeSchema(dir);
    writeFileSync(join(dir, ".env"), "DATABASE_URL=not-a-url\n");
    const result = capture(() => run(["doctor"], dir));
    expect(result.code).toBe(1);
    expect(result.out.join("\n")).toContain("schema    env.schema.json (2 fields)");
    expect(result.err.join("\n")).toContain("error   validate  1 error");
    expect(result.err.join("\n")).toContain("DATABASE_URL: not a url");
    expect(result.err.join("\n")).toContain("error  1 error");
  });

  it("prints GitHub annotations for failures and warnings with --github", () => {
    const dir = temp("github");
    writeSchema(dir);
    writeFileSync(join(dir, ".env"), "DATABASE_URL=not-a-url\n");
    const result = capture(() => run(["doctor", "--github"], dir));
    expect(result.code).toBe(1);
    expect(result.err).toEqual([]);
    expect(result.out.join("\n")).toContain("::error title=envsentinel (validate)::");
    expect(result.out.join("\n")).toContain("DATABASE_URL: not a url");
    // The annotation carries no env value.
    expect(result.out.join("\n")).not.toContain("not-a-url");

    const warnDir = temp("github-warn");
    writeSchema(warnDir);
    writeGenerated(warnDir);
    const warned = capture(() => run(["doctor", "--github"], warnDir));
    expect(warned.code).toBe(0);
    expect(warned.out.join("\n")).toContain("::warning title=envsentinel (env)::missing .env");
  });

  it("rejects --json together with --github", () => {
    const result = capture(() => run(["doctor", "--json", "--github"], healthyProject()));
    expect(result.code).toBe(1);
    expect(result.err.join("\n")).toContain("choose one of --json or --github");
  });

  it("reports a healthy project on stdout and exits 0", () => {
    const dir = healthyProject();
    const result = capture(() => run(["doctor"], dir));
    expect(result.code).toBe(0);
    expect(result.err).toEqual([]);
    expect(result.out.join("\n")).toContain("ok  project looks healthy");
  });

  it("escalates warnings with --strict and documents --scan", () => {
    const dir = temp("cli-strict");
    writeSchema(dir);
    writeGenerated(dir);
    expect(capture(() => run(["doctor"], dir)).code).toBe(0);
    expect(capture(() => run(["doctor", "--strict"], dir)).code).toBe(1);

    const scanned = capture(() => run(["doctor", "--scan", "--json"], dir));
    expect(JSON.parse(scanned.out.join("\n")).checks.map((entry: DoctorCheck) => entry.id)).toContain("scan");
  });

  it("rejects unknown options and unexpected arguments", () => {
    const dir = healthyProject();
    const unknown = capture(() => run(["doctor", "--strict-file"], dir));
    expect(unknown.code).toBe(1);
    expect(unknown.err.join("\n")).toContain("unknown option: --strict-file");

    const extra = capture(() => run(["doctor", "extra"], dir));
    expect(extra.code).toBe(1);
    expect(extra.err.join("\n")).toContain("unexpected argument: extra");
  });

  it("prints the help text", () => {
    const result = capture(() => run(["doctor", "--help"]));
    expect(result.code).toBe(0);
    expect(result.out.join("\n")).toContain("envsentinel doctor");
  });
});

describe("doctor --workspace", () => {
  function monorepo(): string {
    const root = temp("workspace");
    writeFileSync(join(root, "envsentinel.workspace.json"), JSON.stringify({ packages: ["apps/*"] }));
    for (const dir of ["apps/api", "apps/web"]) {
      mkdirSync(join(root, dir), { recursive: true });
      writeSchema(join(root, dir));
      writeFileSync(join(root, dir, ".env"), "DATABASE_URL=postgres://localhost/db\n");
      writeGenerated(join(root, dir));
    }
    return root;
  }

  it("runs in every package and aggregates the exit code", () => {
    const root = monorepo();
    writeFileSync(join(root, "apps", "web", ".env"), "DATABASE_URL=not-a-url\n");
    const result = capture(() => run(["doctor", "--workspace"], root));
    expect(result.code).toBe(1);
    expect(result.out.join("\n")).toContain("# apps/api");
    expect(result.out.join("\n")).toContain("# apps/web");
    expect(result.err.join("\n")).toContain("DATABASE_URL: not a url");
  });

  it("prints one aggregate JSON object", () => {
    const root = monorepo();
    writeFileSync(join(root, "apps", "web", ".env"), "DATABASE_URL=not-a-url\n");
    const result = capture(() => run(["doctor", "--workspace", "--json"], root));
    expect(result.code).toBe(1);
    const report = JSON.parse(result.out.join("\n")) as {
      ok: boolean;
      packages: Array<{ package: string; ok: boolean; checks: DoctorCheck[] }>;
    };
    expect(report.ok).toBe(false);
    expect(report.packages.map((entry) => entry.package)).toEqual(["apps/api", "apps/web"]);
    expect(report.packages[0].ok).toBe(true);
    expect(report.packages[1].ok).toBe(false);
    expect(report.packages[1].checks.some((entry) => entry.id === "validate")).toBe(true);
  });

  it("prefixes GitHub annotations with the package path", () => {
    const root = monorepo();
    writeFileSync(join(root, "apps", "web", ".env"), "DATABASE_URL=not-a-url\n");
    const result = capture(() => run(["doctor", "--workspace", "--github"], root));
    expect(result.code).toBe(1);
    expect(result.out.join("\n")).toContain(
      "::error title=envsentinel (validate)::apps/web: 1 error",
    );
    expect(result.out.join("\n")).not.toContain("# apps");
  });

  it("fails without a workspace file", () => {
    const dir = temp("workspace-missing");
    const result = capture(() => run(["doctor", "--workspace"], dir));
    expect(result.code).toBe(1);
    expect(result.err.join("\n")).toContain("envsentinel.workspace.json not found");
  });
});

const gitAvailable = (() => {
  try {
    execFileSync("git", ["--version"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
})();

function gitRepo(): string {
  const dir = temp("git");
  execFileSync("git", ["init", "-q", dir]);
  execFileSync("git", ["config", "user.email", "test@example.com"], { cwd: dir });
  execFileSync("git", ["config", "user.name", "Test User"], { cwd: dir });
  execFileSync("git", ["config", "commit.gpgsign", "false"], { cwd: dir });
  return dir;
}

function writeEnvProject(dir: string): void {
  writeSchema(dir);
  writeFileSync(join(dir, ".env"), "DATABASE_URL=postgres://localhost/db\nPORT=3000\n");
  writeGenerated(dir);
}

describe.skipIf(!gitAvailable)("doctor git hygiene", () => {
  it("fails when .env is tracked, warns when it is not ignored, and passes when ignored", () => {
    const dir = gitRepo();
    writeEnvProject(dir);

    execFileSync("git", ["add", "--", ".env"], { cwd: dir });
    const tracked = check(runDoctor(dir), "git");
    expect(tracked?.status).toBe("error");
    expect(tracked?.message).toBe(".env is tracked by git");
    expect(tracked?.details?.[0]).toContain("git rm --cached .env");

    execFileSync("git", ["rm", "-q", "--cached", ".env"], { cwd: dir });
    const untracked = check(runDoctor(dir), "git");
    expect(untracked?.status).toBe("warn");
    expect(untracked?.message).toBe(".env is not ignored by git");

    writeFileSync(join(dir, ".gitignore"), ".env\n");
    const ignored = check(runDoctor(dir), "git");
    expect(ignored?.status).toBe("ok");
    expect(ignored?.message).toBe(".env is ignored by git");
  });

  it("still reports a tracked env file that was deleted from the working tree", () => {
    const dir = gitRepo();
    writeEnvProject(dir);
    execFileSync("git", ["add", "--", ".env"], { cwd: dir });
    execFileSync("git", ["commit", "-qm", "track .env"], { cwd: dir });
    rmSync(join(dir, ".env"));

    const report = runDoctor(dir);
    // The file is gone, but the values are still in the index and the history.
    expect(check(report, "env")?.status).toBe("warn");
    expect(check(report, "git")?.status).toBe("error");
    expect(check(report, "git")?.message).toBe(".env is tracked by git");
    expect(report.ok).toBe(false);
  });

  it("checks the env file relative to the repository root from a subdirectory", () => {
    const dir = gitRepo();
    const sub = join(dir, "apps", "api");
    mkdirSync(sub, { recursive: true });
    writeEnvProject(sub);
    writeFileSync(join(dir, ".gitignore"), "apps/api/.env\n");

    const result = capture(() => run(["doctor", "--json"], sub));
    const report = JSON.parse(result.out.join("\n")) as DoctorReport;
    expect(check(report, "git")?.status).toBe("ok");
  });

  it("does not police .env.example, which is meant to be committed", () => {
    const dir = gitRepo();
    writeSchema(dir);
    writeFileSync(join(dir, ".env.example"), exampleFromSchema(parseSchema({ fields: FIELDS })));
    execFileSync("git", ["add", "--", ".env.example"], { cwd: dir });

    const report = runDoctor(dir, { env: ".env.example" });
    expect(check(report, "git")).toBeUndefined();
  });

  it("polices a custom env file name too, not only .env", () => {
    const dir = gitRepo();
    writeSchema(dir);
    writeFileSync(join(dir, "prod.env"), "DATABASE_URL=postgres://localhost/db\n");
    execFileSync("git", ["add", "--", "prod.env"], { cwd: dir });

    const report = runDoctor(dir, { env: "prod.env" });
    expect(check(report, "git")?.status).toBe("error");
    expect(check(report, "git")?.message).toBe("prod.env is tracked by git");
  });
});

describe.skipIf(!gitAvailable)("gitFileState", () => {
  it("reports the tracked and ignored state of a path", () => {
    const dir = gitRepo();
    writeFileSync(join(dir, ".env"), "A=1\n");
    writeFileSync(join(dir, ".gitignore"), ".env\n");
    expect(gitFileState(dir, ".env")).toEqual({ tracked: false, ignored: true });

    execFileSync("git", ["add", "-f", "--", ".env"], { cwd: dir });
    expect(gitFileState(dir, ".env")).toEqual({ tracked: true, ignored: true });
  });

  it("treats a repository entry that starts with dots as inside", () => {
    const dir = gitRepo();
    writeFileSync(join(dir, "..env"), "A=1\n");
    writeFileSync(join(dir, ".gitignore"), "..env\n");
    // "..env" is a file name, not the parent directory.
    expect(gitFileState(dir, "..env")).toEqual({ tracked: false, ignored: true });
  });

  it("returns undefined outside a work tree or outside the repository", () => {
    expect(gitFileState(temp("no-repo"), ".env")).toBeUndefined();

    const dir = gitRepo();
    writeFileSync(join(dir, ".env"), "A=1\n");
    expect(gitFileState(dir, join(dir, "..", "outside.env"))).toBeUndefined();
  });

  it("canonicalises a symlinked working directory", () => {
    const dir = gitRepo();
    writeFileSync(join(dir, ".env"), "A=1\n");
    const link = join(temp("link"), "repo");
    symlinkSync(dir, link, process.platform === "win32" ? "junction" : "dir");
    expect(gitFileState(link, ".env")).toEqual({ tracked: false, ignored: false });
  });
});
