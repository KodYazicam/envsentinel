import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { run } from "../src/cli.js";

function temp(): string {
  return mkdtempSync(join(tmpdir(), "envsentinel-annotations-"));
}

function project(fields: unknown): string {
  const dir = temp();
  writeFileSync(join(dir, "env.schema.json"), JSON.stringify({ fields }));
  return dir;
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

describe("check --github annotations", () => {
  it("annotates errors with the env file and assignment line", () => {
    const dir = project({ PORT: { type: "number" } });
    writeFileSync(join(dir, ".env"), "PORT=nope\n");
    const result = capture(() => run(["check", "--github", "--strict-file"], dir));
    expect(result.code).toBe(1);
    expect(result.out).toEqual(["::error file=.env,line=1,title=envsentinel::PORT: not a number"]);
    expect(result.err).toEqual([]);
  });

  it("annotates warnings, duplicate assignments, and missing keys", () => {
    const dir = project({
      DATABASE_URL: { type: "url", required: true },
      A: { type: "string", required: false },
    });
    writeFileSync(join(dir, ".env"), "UNKNOWN=1\nA=1\nA=2\n");
    const result = capture(() => run(["check", "--github", "--strict-file"], dir));
    expect(result.code).toBe(1);
    const out = result.out.join("\n");
    expect(out).toContain(
      "::warning file=.env,line=1,title=envsentinel::UNKNOWN: variable is not declared in the schema",
    );
    expect(out).toContain(
      "::warning file=.env,line=3,title=envsentinel::A: duplicate assignment (2 occurrences; the last one wins)",
    );
    // A missing key has no line to point at, so the annotation is file-only.
    expect(out).toContain(
      "::error file=.env,title=envsentinel::DATABASE_URL: missing required variable",
    );
  });

  it("escapes workflow-command properties and messages", () => {
    const dir = project({ NODE_ENV: { type: "enum", values: ["a%b", "c\nd"] } });
    const name = "weird,file:name.env";
    writeFileSync(join(dir, name), "NODE_ENV=x\n");
    const result = capture(() => run(["check", "--github", "--strict-file", "--env", name], dir));
    expect(result.out).toEqual([
      "::error file=weird%2Cfile%3Aname.env,line=1,title=envsentinel::NODE_ENV: expected one of: a%25b, c%0Ad",
    ]);
  });

  it("reports appended defaults as notices", () => {
    const dir = project({ A: { type: "string", default: "1" } });
    const result = capture(() => run(["check", "--github", "--fix"], dir));
    expect(result.code).toBe(0);
    expect(result.out).toEqual(["::notice file=.env,title=envsentinel::fixed A"]);
  });

  it("prints nothing when the check passes", () => {
    const dir = project({ A: { type: "string", required: false } });
    writeFileSync(join(dir, ".env"), "A=ok\n");
    const result = capture(() => run(["check", "--github"], dir));
    expect(result.code).toBe(0);
    expect(result.out).toEqual([]);
  });

  it("rejects --github together with --json", () => {
    const dir = project({});
    const result = capture(() => run(["check", "--github", "--json"], dir));
    expect(result.code).toBe(1);
    expect(result.err.join("\n")).toContain("choose one of --json or --github");
  });
});

describe("check --github --workspace annotations", () => {
  it("uses workspace-relative paths for every package", () => {
    const root = temp();
    mkdirSync(join(root, "apps", "api"), { recursive: true });
    mkdirSync(join(root, "apps", "web"), { recursive: true });
    writeFileSync(join(root, "envsentinel.workspace.json"), JSON.stringify({ packages: ["apps/*"] }));
    writeFileSync(
      join(root, "apps", "api", "env.schema.json"),
      JSON.stringify({ fields: { A: { type: "string", required: false } } }),
    );
    writeFileSync(join(root, "apps", "api", ".env"), "A=ok\n");
    writeFileSync(
      join(root, "apps", "web", "env.schema.json"),
      JSON.stringify({ fields: { B: { type: "number" } } }),
    );
    writeFileSync(join(root, "apps", "web", ".env"), "B=nope\n");

    const result = capture(() => run(["check", "--github", "--workspace", "--strict-file"], root));
    expect(result.code).toBe(1);
    expect(result.out.join("\n")).toContain(
      "::error file=apps/web/.env,line=1,title=envsentinel::B: not a number",
    );
    expect(result.out.join("\n")).not.toContain("apps/api/.env");
  });

  it("annotates a package that cannot load", () => {
    const root = temp();
    mkdirSync(join(root, "pkg"), { recursive: true });
    writeFileSync(join(root, "envsentinel.workspace.json"), JSON.stringify({ packages: ["pkg"] }));
    const result = capture(() => run(["check", "--github", "--workspace"], root));
    expect(result.code).toBe(1);
    expect(result.out.join("\n")).toContain("::error title=envsentinel::pkg: schema not found");
  });
});
