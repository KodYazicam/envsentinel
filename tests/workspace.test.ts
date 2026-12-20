import { existsSync, mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { loadWorkspace } from "../src/workspace.js";
import { run } from "../src/cli.js";

function temp(prefix: string): string {
  return mkdtempSync(join(tmpdir(), `envsentinel-${prefix}-`));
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

function monorepo(): string {
  const root = temp("workspace");
  for (const dir of ["apps/api", "apps/web", "packages/lib"]) {
    mkdirSync(join(root, dir), { recursive: true });
  }
  writeFileSync(
    join(root, "envsentinel.workspace.json"),
    JSON.stringify({ packages: ["apps/*", "packages/*"] }),
  );
  return root;
}

function writeSchema(dir: string, fields: unknown): void {
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "env.schema.json"), JSON.stringify({ fields }));
}

describe("loadWorkspace", () => {
  it("expands globs to existing directories, sorted and de-duplicated", () => {
    const root = monorepo();
    writeFileSync(
      join(root, "envsentinel.workspace.json"),
      JSON.stringify({ packages: ["packages/*", "apps/api", "apps/*", "apps/*"] }),
    );

    expect(loadWorkspace(root).packages).toEqual(
      [join(root, "apps/api"), join(root, "apps/web"), join(root, "packages/lib")].sort(),
    );
  });

  it("wildcards skip hidden and build directories, explicit patterns still address them", () => {
    const root = monorepo();
    for (const dir of ["apps/node_modules", "apps/dist", "apps/.cache"]) {
      mkdirSync(join(root, dir), { recursive: true });
    }

    expect(loadWorkspace(root).packages).toEqual(
      [join(root, "apps/api"), join(root, "apps/web"), join(root, "packages/lib")].sort(),
    );

    writeFileSync(
      join(root, "envsentinel.workspace.json"),
      JSON.stringify({ packages: ["apps/node_modules"] }),
    );
    expect(loadWorkspace(root).packages).toEqual([join(root, "apps/node_modules")]);
  });

  it("skips non-directories and names that do not match the wildcard", () => {
    const root = monorepo();
    writeFileSync(join(root, "apps", "README.md"), "");
    mkdirSync(join(root, "apps", "legacy"));
    writeFileSync(
      join(root, "envsentinel.workspace.json"),
      JSON.stringify({ packages: ["apps/a*"] }),
    );

    expect(loadWorkspace(root).packages).toEqual([join(root, "apps/api")]);
  });

  it("loads a config saved with a UTF-8 BOM", () => {
    const root = monorepo();
    writeFileSync(
      join(root, "envsentinel.workspace.json"),
      `\uFEFF${JSON.stringify({ packages: ["apps/*"] })}`,
    );
    expect(loadWorkspace(root).packages).toHaveLength(2);
  });

  it("reports a missing config file", () => {
    expect(() => loadWorkspace(temp("workspace-missing"))).toThrow(/envsentinel\.workspace\.json not found/);
  });

  it("reports invalid JSON without echoing the file", () => {
    const root = monorepo();
    writeFileSync(join(root, "envsentinel.workspace.json"), '{"packages": ["apps/*"');
    expect(() => loadWorkspace(root)).toThrow(/envsentinel\.workspace\.json: invalid JSON/);
  });

  const invalid: Array<[string, unknown, RegExp]> = [
    ["non-object", [], /expected a JSON object/],
    ["missing packages", {}, /"packages" must be a non-empty array/],
    ["empty packages", { packages: [] }, /"packages" must be a non-empty array/],
    ["non-string package", { packages: [1] }, /"packages" must be a non-empty array/],
    ["blank package", { packages: ["  "] }, /"packages" must be a non-empty array/],
    ["absolute package", { packages: ["/apps/*"] }, /package pattern must be relative/],
    ["parent package", { packages: ["../outside"] }, /package pattern must stay inside the workspace/],
    ["parent segment", { packages: ["apps/../packages"] }, /package pattern must stay inside the workspace/],
    ["no matches", { packages: ["nope/*"] }, /no packages matched/],
  ];

  it("rejects a package that resolves outside the workspace through a symlink", () => {
    const root = monorepo();
    const outside = temp("workspace-outside");
    symlinkSync(outside, join(root, "linked"), "dir");
    writeFileSync(
      join(root, "envsentinel.workspace.json"),
      JSON.stringify({ packages: ["linked"] }),
    );
    expect(() => loadWorkspace(root)).toThrow(/package resolves outside the workspace/);
  });

  it("allows a symlink that stays inside the workspace", () => {
    const root = monorepo();
    symlinkSync(join(root, "apps", "api"), join(root, "alias"), "dir");
    writeFileSync(
      join(root, "envsentinel.workspace.json"),
      JSON.stringify({ packages: ["alias"] }),
    );
    expect(loadWorkspace(root).packages).toEqual([join(root, "alias")]);
  });

  it.each(invalid)("rejects %s", (_label, config, message) => {
    const root = monorepo();
    writeFileSync(join(root, "envsentinel.workspace.json"), JSON.stringify(config));
    expect(() => loadWorkspace(root)).toThrow(message);
  });
});

describe("cli --workspace", () => {
  it("checks every package and aggregates the exit code", () => {
    const root = monorepo();
    writeSchema(join(root, "apps/api"), { API_KEY: { type: "string", required: true } });
    writeFileSync(join(root, "apps/api", ".env"), "API_KEY=value\n");
    writeSchema(join(root, "apps/web"), { WEB_KEY: { type: "string", required: true } });
    writeFileSync(join(root, "apps/web", ".env"), "");
    writeSchema(join(root, "packages/lib"), { LIB: { type: "number" } });
    writeFileSync(join(root, "packages/lib", ".env"), "LIB=1\n");

    const result = capture(() => run(["check", "--workspace", "--strict-file"], root));
    expect(result.code).toBe(1);
    expect(result.out.join("\n")).toContain("# apps/api");
    expect(result.out.join("\n")).toContain("# apps/web");
    expect(result.out.join("\n")).toContain("# packages/lib");
    expect(result.err.join("\n")).toContain("WEB_KEY: missing required variable");
    expect(result.out.join("\n")).toContain("ok  1 variables");
  });

  it("keeps going when a package cannot load", () => {
    const root = monorepo();
    writeSchema(join(root, "apps/api"), { A: { type: "string", required: false } });

    const result = capture(() => run(["check", "--workspace"], root));
    expect(result.code).toBe(1);
    expect(result.err.join("\n")).toContain("error  apps/web: schema not found");
    expect(result.err.join("\n")).toContain("error  packages/lib: schema not found");
    expect(result.out.join("\n")).toContain("# apps/api");
  });

  it("prints one aggregate JSON document without values", () => {
    const root = monorepo();
    writeSchema(join(root, "apps/api"), { A: { type: "string", required: true } });
    writeFileSync(join(root, "apps/api", ".env"), "A=value\n");
    writeSchema(join(root, "apps/web"), { B: { type: "url", required: true } });
    writeFileSync(join(root, "apps/web", ".env"), "B=not-a-url\n");

    const result = capture(() => run(["check", "--workspace", "--json", "--strict-file"], root));
    expect(result.code).toBe(1);
    const report = JSON.parse(result.out.join("\n")) as {
      ok: boolean;
      packages: Array<{ package: string; ok?: boolean; issues?: Array<{ key: string }>; error?: string }>;
    };
    expect(report.ok).toBe(false);
    expect(report.packages).toHaveLength(3);
    const web = report.packages.find((entry) => entry.package === "apps/web");
    expect(web?.ok).toBe(false);
    expect(web?.issues?.some((issue) => issue.key === "B")).toBe(true);
    expect(report.packages.find((entry) => entry.package === "packages/lib")?.error).toMatch(/schema not found/);
    expect(JSON.stringify(report)).not.toContain("not-a-url");
  });

  it("generates examples in every package", () => {
    const root = monorepo();
    for (const dir of ["apps/api", "apps/web", "packages/lib"]) {
      writeSchema(join(root, dir), { PORT: { type: "number", default: "3000" } });
    }

    const result = capture(() => run(["example", "--workspace"], root));
    expect(result.code).toBe(0);
    for (const dir of ["apps/api", "apps/web", "packages/lib"]) {
      expect(existsSync(join(root, dir, ".env.example"))).toBe(true);
      expect(readFileSync(join(root, dir, ".env.example"), "utf8")).toContain("PORT=3000");
    }
  });

  it("diffs every package and fails when any package misses keys", () => {
    const root = monorepo();
    writeFileSync(join(root, "apps/api", ".env.example"), "A=1\n");
    writeFileSync(join(root, "apps/api", ".env"), "A=1\n");
    writeFileSync(join(root, "apps/web", ".env.example"), "B=1\n");
    writeFileSync(join(root, "apps/web", ".env"), "");

    const result = capture(() => run(["diff", "--workspace"], root));
    expect(result.code).toBe(1);
    expect(result.err.join("\n")).toContain("missing  B");
    expect(result.out.join("\n")).toContain("# apps/web");
  });

  it("refuses a package that escapes the workspace before writing outside it", () => {
    const root = monorepo();
    const outside = temp("workspace-escape");
    writeSchema(outside, { A: { type: "string", default: "1" } });
    symlinkSync(outside, join(root, "linked"), "dir");
    writeFileSync(
      join(root, "envsentinel.workspace.json"),
      JSON.stringify({ packages: ["linked"] }),
    );

    const result = capture(() => run(["check", "--workspace", "--fix"], root));
    expect(result.code).toBe(1);
    expect(result.err.join("\n")).toContain("package resolves outside the workspace");
    expect(existsSync(join(outside, ".env"))).toBe(false);
  });

  it("rejects --workspace on commands that do not support it", () => {
    const root = monorepo();
    const result = capture(() => run(["scan", "--workspace"], root));
    expect(result.code).toBe(1);
    expect(result.err.join("\n")).toContain("--workspace is not supported for scan");
  });

  it("rejects printing generated files to stdout in workspace mode", () => {
    const root = monorepo();
    for (const cmd of ["example", "types"]) {
      for (const flag of ["-o", "--out"]) {
        const result = capture(() => run([cmd, "--workspace", flag, "-"], root));
        expect(result.code).toBe(1);
        expect(result.err.join("\n")).toContain(`--workspace cannot be combined with -o -`);
        expect(result.out).toEqual([]);
      }
    }
  });

  it("rejects an output path that leaves the package in workspace mode", () => {
    const root = monorepo();
    for (const cmd of ["example", "types"]) {
      for (const out of ["../shared", "/tmp/shared"]) {
        const result = capture(() => run([cmd, "--workspace", "-o", out], root));
        expect(result.code).toBe(1);
        expect(result.err.join("\n")).toContain("--workspace resolves -o inside each package");
      }
    }
  });
});
