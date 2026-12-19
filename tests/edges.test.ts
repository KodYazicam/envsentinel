import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { invokedDirectly } from "../src/main.js";
import { loadEnvFile, loadSchema, readTextFile, walkScanFiles } from "../src/project.js";
import { isScannableFile, scanText, shouldScanFile, shouldSkipDir } from "../src/scan.js";
import { packageVersion } from "../src/version.js";

function temp(prefix: string): string {
  return mkdtempSync(join(tmpdir(), `envsentinel-${prefix}-`));
}

describe("project loading", () => {
  it("prefers env.schema.json and falls back to envsentinel.schema.json", () => {
    const dir = temp("project");
    writeFileSync(join(dir, "envsentinel.schema.json"), JSON.stringify({ name: "fallback", fields: {} }));
    expect(loadSchema(dir).schema.name).toBe("fallback");

    writeFileSync(join(dir, "env.schema.json"), JSON.stringify({ name: "primary", fields: {} }));
    expect(loadSchema(dir).schema.name).toBe("primary");
  });

  it("loads an explicit schema and returns its absolute path", () => {
    const dir = temp("project-explicit");
    writeFileSync(join(dir, "custom.json"), JSON.stringify({ fields: { A: { type: "string" } } }));

    const loaded = loadSchema(dir, "custom.json");
    expect(loaded.path).toBe(join(dir, "custom.json"));
    expect(loaded.schema.fields.A.type).toBe("string");
  });

  it("throws a helpful error when no schema exists", () => {
    expect(() => loadSchema(temp("project-missing"))).toThrow(/schema not found/);
  });

  it("names the file when the schema JSON is broken", () => {
    const dir = temp("project-broken");
    writeFileSync(join(dir, "env.schema.json"), "{oops");
    expect(() => loadSchema(dir)).toThrow(/env\.schema\.json: invalid JSON/);
  });

  it("does not echo schema content in a JSON parse error", () => {
    const dir = temp("project-broken-secret");
    writeFileSync(
      join(dir, "env.schema.json"),
      '{"fields": {"API_KEY": {"type": "string", "default": "sk-do-not-echo-this"',
    );
    let message = "";
    try {
      loadSchema(dir);
    } catch (error) {
      message = (error as Error).message;
    }
    expect(message).toMatch(/env\.schema\.json: invalid JSON/);
    expect(message).not.toContain("sk-do-not-echo-this");
  });

  it("does not echo a long truncated snippet in a JSON parse error", () => {
    const dir = temp("project-broken-long");
    writeFileSync(
      join(dir, "env.schema.json"),
      '{"LONG_PREFIX_FIELD_NAME": 1, "API_KEY": ["sk-do-not-echo-this",]}',
    );
    let message = "";
    try {
      loadSchema(dir);
    } catch (error) {
      message = (error as Error).message;
    }
    expect(message).toMatch(/env\.schema\.json: invalid JSON/);
    expect(message).not.toContain("do-not-echo");
  });

  it("loads a schema saved with a UTF-8 BOM", () => {
    const dir = temp("project-bom");
    writeFileSync(
      join(dir, "env.schema.json"),
      `\uFEFF${JSON.stringify({ fields: { A: { type: "string" } } })}`,
    );
    expect(loadSchema(dir).schema.fields.A.type).toBe("string");
  });

  it("prefixes read errors with the requested label", () => {
    const dir = temp("project-read-label");
    expect(() => readTextFile(dir, "env.schema.json")).toThrow(/env\.schema\.json: cannot read/);
  });

  it("reports unreadable schema paths separately from invalid JSON", () => {
    const dir = temp("project-dir-schema");
    expect(() => loadSchema(dir, ".")).toThrow(/cannot read schema/);
  });

  it("returns an empty map for a missing env file", () => {
    const dir = temp("project-env");
    expect(loadEnvFile(dir, ".env")).toEqual({});
    writeFileSync(join(dir, ".env"), "A=1\n");
    expect(loadEnvFile(dir, ".env")).toEqual({ A: "1" });
  });
});

describe("walkScanFiles", () => {
  it("collects supported extensions and skips ignored directories", () => {
    const root = temp("walk");
    mkdirSync(join(root, "src"));
    mkdirSync(join(root, "node_modules"));
    for (const name of [
      "a.env",
      ".env.local",
      "notes.txt",
      ".npmrc",
      "server.pem",
      "Dockerfile",
      "Dockerfile.prod",
      "image.png",
      "archive.zip",
    ]) {
      writeFileSync(join(root, name), "");
    }
    writeFileSync(join(root, "src", "b.ts"), "");
    writeFileSync(join(root, "src", "c.md"), "");
    writeFileSync(join(root, "src", "app.sh"), "");
    writeFileSync(join(root, "node_modules", "e.js"), "");

    expect(walkScanFiles(root).map((file) => file.slice(root.length + 1)).sort()).toEqual(
      [
        ".env.local",
        ".npmrc",
        "Dockerfile",
        "Dockerfile.prod",
        "a.env",
        "notes.txt",
        "server.pem",
        "src/app.sh",
        "src/b.ts",
        "src/c.md",
      ].sort(),
    );
  });

  it("skips lockfiles and documented example files while walking", () => {
    const root = temp("walk-skip");
    writeFileSync(join(root, "package-lock.json"), "");
    writeFileSync(join(root, ".env.example"), "");
    writeFileSync(join(root, ".env"), "");

    expect(walkScanFiles(root)).toEqual([join(root, ".env")]);
  });

  it("returns the accumulator for an unreadable directory", () => {
    expect(walkScanFiles(join(temp("walk-missing"), "nope"))).toEqual([]);
  });

  it("returns entries in a deterministic order", () => {
    const root = temp("walk-order");
    for (const name of ["c.env", "a.env", "b.env"]) writeFileSync(join(root, name), "");
    expect(walkScanFiles(root).map((file) => file.slice(root.length + 1))).toEqual([
      "a.env",
      "b.env",
      "c.env",
    ]);
  });

  it("skips non-regular files", () => {
    if (process.platform === "win32") return; // no mkfifo
    const root = temp("walk-fifo");
    writeFileSync(join(root, "a.env"), "");
    execFileSync("mkfifo", [join(root, "pipe.env")]);
    expect(walkScanFiles(root)).toEqual([join(root, "a.env")]);
  });
});

describe("scan helpers", () => {
  it("recognises text extensions and secret-bearing file names", () => {
    for (const name of [
      "app.tsx",
      "main.go",
      "infra.tf",
      "secrets.tfvars",
      "server.pem",
      "id_rsa",
      ".netrc",
      ".npmrc",
      "Dockerfile",
      "Dockerfile.prod",
      ".env.production",
      "settings.toml",
      "config.properties",
      "notebook.ipynb",
      "events.jsonl",
      "terraform.tfstate",
      "go.mod",
      "Gemfile",
      ".vault-token",
      "prod.credentials",
      "query.graphql",
    ]) {
      expect(isScannableFile(name)).toBe(true);
    }
    for (const name of [
      "image.png",
      "archive.zip",
      "package-lock.json",
      ".env.example",
      "no-extension",
    ]) {
      expect(isScannableFile(name)).toBe(false);
    }
  });

  it("skips documented placeholder and lock files", () => {
    for (const file of [
      ".env.example",
      "sub/.env.sample",
      ".env.template",
      "package-lock.json",
      "pnpm-lock.yaml",
      "yarn.lock",
      "Cargo.lock",
      "go.sum",
      "C:\\repo\\package-lock.json",
    ]) {
      expect(shouldScanFile(file)).toBe(false);
    }
    expect(shouldScanFile(".env")).toBe(true);
    expect(shouldScanFile("src/app.ts")).toBe(true);
  });

  it("skips known build and vendor directories", () => {
    for (const dir of [
      "node_modules",
      ".git",
      "dist",
      "out",
      "target",
      "coverage",
      ".svelte-kit",
      "bower_components",
      ".venv",
      "vendor",
      ".hg",
      ".svn",
      ".yarn",
      ".pnpm-store",
      ".gradle",
      ".pytest_cache",
    ]) {
      expect(shouldSkipDir(dir)).toBe(true);
    }
    expect(shouldSkipDir("src")).toBe(false);
  });

  it("reports secrets in comment lines", () => {
    const secret = ["sk-", "abcdefghijklmnopqrstuvwxyz123456"].join("");
    const leaks = scanText(".env", `# TOKEN=${secret}\n`);
    expect(leaks).toHaveLength(1);
    expect(leaks[0]).toMatchObject({ file: ".env", line: 1, kind: "openai-key", key: "TOKEN" });
    // A comment without a secret stays quiet.
    expect(scanText(".env", "# just a note about the port\n")).toEqual([]);
  });

  it("keeps the assignment key for export lines", () => {
    const secret = ["sk-", "abcdefghijklmnopqrstuvwxyz123456"].join("");
    const leaks = scanText(".env", `export TOKEN=${secret}\n`);
    expect(leaks[0]?.kind).toBe("openai-key");
    expect(leaks[0]?.key).toBe("TOKEN");
    expect(scanText(".env", `export\tTABBED=${secret}\n`)[0]?.key).toBe("TABBED");
  });

  it("attributes the key of a structured assignment", () => {
    const secret = ["sk-", "abcdefghijklmnopqrstuvwxyz123456"].join("");
    expect(scanText("config.json", `{"token": "${secret}"}\n`)[0]?.key).toBe("token");
    expect(scanText("config.json", `db.password = "${secret}"\n`)[0]?.key).toBe("db.password");
    expect(scanText("config.json", `"${secret}"\n`)[0]?.key).toBeUndefined();
  });
});

describe("scan ignore directives", () => {
  const secret = ["sk-", "abcdefghijklmnopqrstuvwxyz123456"].join("");

  it("skips a line marked with envsentinel-ignore", () => {
    const source = `A=${secret} # envsentinel-ignore\nB=${secret}\n`;
    expect(scanText("fixture.env", source).map((leak) => leak.line)).toEqual([2]);
  });

  it("skips exactly the next line after envsentinel-ignore-next-line", () => {
    const source = `# envsentinel-ignore-next-line\nA=${secret}\nB=${secret}\n`;
    expect(scanText("fixture.env", source).map((leak) => leak.line)).toEqual([3]);
  });

  it("does not skip the marker line itself with envsentinel-ignore-next-line", () => {
    const source = `A=${secret} # envsentinel-ignore-next-line\nB=${secret}\nC=${secret}\n`;
    expect(scanText("fixture.env", source).map((leak) => leak.line)).toEqual([1, 3]);
  });

  it("keeps stacked next-line markers pointing at the line after them", () => {
    const source = `# envsentinel-ignore-next-line\n# envsentinel-ignore-next-line\nA=${secret}\n`;
    expect(scanText("fixture.env", source)).toEqual([]);
  });

  it("skips the whole file with envsentinel-ignore-file", () => {
    expect(scanText("fixture.env", `# envsentinel-ignore-file\nA=${secret}\n`)).toEqual([]);
    expect(scanText("fixture.env", `envsentinel-ignore-file\nA=${secret}\n`)).toEqual([]);
    expect(scanText("fixture.env", `// envsentinel-ignore-file: generated fixture\nA=${secret}\n`)).toEqual([]);
  });

  it("does not exempt a file that only documents the marker", () => {
    const source = `A known false positive can be suppressed with \`envsentinel-ignore-file\` anywhere.\nA=${secret}\n`;
    expect(scanText("README.md", source).map((leak) => leak.line)).toEqual([2]);
  });

  it("does not read a markdown bullet as a comment leader", () => {
    // `* envsentinel-ignore-file ...` in a list is documentation, not a marker.
    const source = `* envsentinel-ignore-file skips a file\nA=${secret}\n`;
    expect(scanText("README.md", source).map((leak) => leak.line)).toEqual([2]);
    // A real block comment still suppresses the file.
    expect(scanText("fixture.env", `/* envsentinel-ignore-file */\nA=${secret}\n`)).toEqual([]);
  });

  it("works with any comment syntax", () => {
    expect(scanText("config.ts", `const token = "${secret}"; // envsentinel-ignore\n`)).toEqual([]);
    expect(scanText("config.yml", `token: ${secret}\n# envsentinel-ignore-next-line\ntoken2: ${secret}\n`)).toHaveLength(1);
  });

  it("ignores near misses and case variants", () => {
    for (const marker of ["envsentinel-ignore-next", "envsentinel-ignore-files", "ENVSENTINEL-IGNORE"]) {
      const source = `# ${marker}\nA=${secret}\n`;
      expect(scanText("fixture.env", source).map((leak) => leak.line)).toEqual([2]);
    }
  });
});

describe("entrypoint and version", () => {
  it("returns false when the module url cannot be resolved", () => {
    expect(invokedDirectly("not a url")).toBe(false);
  });

  it("returns false when there is no entry script", () => {
    const saved = process.argv[1];
    process.argv[1] = "";
    try {
      expect(invokedDirectly("file:///x")).toBe(false);
    } finally {
      process.argv[1] = saved;
    }
  });

  it("reads the package version and falls back for a missing package.json", () => {
    const pkg = JSON.parse(readFileSync(join(process.cwd(), "package.json"), "utf8")) as { version: string };
    expect(packageVersion()).toBe(pkg.version);
    expect(packageVersion("file:///definitely/not/here/version.js")).toBe("1.0.0");
  });
});
