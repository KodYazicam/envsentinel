import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  diffEnv,
  doctorProject,
  generateExample,
  generateTypes,
  initSchema,
  scanSecrets,
  validateEnvironment,
} from "../src/mcp-tools.js";
import { createMcpServer } from "../src/mcp.js";
import { FAKE_OPENAI_KEY } from "./fixtures.js";

function fixture(): string {
  const root = mkdtempSync(join(tmpdir(), "envsentinel-mcp-"));
  writeFileSync(
    join(root, "env.schema.json"),
    JSON.stringify(
      {
        name: "demo",
        fields: {
          PORT: { type: "number", default: "3000" },
          DATABASE_URL: { type: "url", required: true },
        },
      },
      null,
      2,
    ),
  );
  writeFileSync(
    join(root, ".env"),
    "PORT=4000\nDATABASE_URL=https://db.local\n",
  );
  writeFileSync(join(root, ".env.example"), "PORT=0\nDATABASE_URL=postgres://user:pass@localhost:5432/app\n");
  writeFileSync(join(root, "leak.env"), `TOKEN=${FAKE_OPENAI_KEY}\n`);
  return root;
}

describe("envsentinel mcp tools", () => {
  it("validates an env file without returning values", () => {
    const root = fixture();
    const result = validateEnvironment({ root });
    expect(result.ok).toBe(true);
    expect(result.variables).toBe(2);
    expect(result.issues).toEqual([]);
    expect(JSON.stringify(result)).not.toContain("https://db.local");
    expect(JSON.stringify(result)).not.toContain("4000");
  });

  it("reports missing keys without values", () => {
    const root = mkdtempSync(join(tmpdir(), "envsentinel-mcp-missing-"));
    writeFileSync(
      join(root, "env.schema.json"),
      JSON.stringify({ fields: { DATABASE_URL: { type: "url", required: true } } }),
    );
    writeFileSync(join(root, ".env"), "");
    const result = validateEnvironment({ root });
    expect(result.ok).toBe(false);
    expect(result.issues.some((issue) => issue.key === "DATABASE_URL")).toBe(true);
  });

  it("attributes an issue to its assignment line like the CLI", () => {
    const root = mkdtempSync(join(tmpdir(), "envsentinel-mcp-line-"));
    writeFileSync(
      join(root, "env.schema.json"),
      JSON.stringify({ fields: { PORT: { type: "number" } } }),
    );
    writeFileSync(join(root, ".env"), "PORT=not-a-number\n");
    expect(validateEnvironment({ root }).issues).toEqual([
      { key: "PORT", message: "not a number", severity: "error", line: 1 },
    ]);

    // A repeated key reports the last assignment, exactly like `check`.
    writeFileSync(join(root, ".env"), "PORT=1\nPORT=2\n");
    expect(validateEnvironment({ root }).issues).toEqual([
      {
        key: "PORT",
        message: "duplicate assignment (2 occurrences; the last one wins)",
        severity: "warning",
        line: 2,
      },
    ]);
  });

  it("scans a repository and skips the example file", () => {
    const root = fixture();
    const result = scanSecrets({ root });
    expect(result.root).toBe(root);
    expect(result.scannedFiles).toBeGreaterThan(0);
    expect(result.leaks.some((leak) => leak.file === "leak.env")).toBe(true);
    expect(result.leaks.some((leak) => leak.file === ".env.example")).toBe(false);
    expect(JSON.stringify(result)).not.toContain("sk-abcdefghijklmnopqrstuvwxyz");
  });

  it("scans text without touching the filesystem", () => {
    const result = scanSecrets({ text: `TOKEN=${FAKE_OPENAI_KEY}\n` });
    expect(result.root).toBeNull();
    expect(result.leaks[0]?.file).toBe("<text>");
    expect(result.leaks[0]?.kind).toBe("openai-key");
  });

  it("does not expose line fingerprints in scan results", () => {
    const text = scanSecrets({ text: `TOKEN=${FAKE_OPENAI_KEY}\n` });
    expect(text.leaks).toEqual([{ file: "<text>", line: 1, kind: "openai-key", key: "TOKEN" }]);

    const tree = scanSecrets({ root: fixture() });
    for (const leak of tree.leaks) expect(Object.keys(leak).sort()).not.toContain("fingerprint");
    expect(JSON.stringify(tree)).not.toContain("fingerprint");
  });

  it("skips excluded paths during a tree scan", () => {
    const root = fixture();
    writeFileSync(join(root, "other.env"), `OTHER=${FAKE_OPENAI_KEY}\n`);
    const all = scanSecrets({ root });
    expect(all.leaks.map((leak) => leak.file).sort()).toEqual(["leak.env", "other.env"]);

    const filtered = scanSecrets({ root, exclude: ["leak.env"] });
    expect(filtered.leaks.map((leak) => leak.file)).toEqual(["other.env"]);
  });

  it("rejects a missing or non-directory scan root instead of reporting a clean scan", () => {
    const root = mkdtempSync(join(tmpdir(), "envsentinel-mcp-scan-root-"));
    expect(() => scanSecrets({ root: join(root, "nope") })).toThrow(/scan root not found/);
    writeFileSync(join(root, "file.env"), "A=1\n");
    expect(() => scanSecrets({ root: join(root, "file.env") })).toThrow(/scan root is not a directory/);
  });

  it("generates example and type content", () => {
    const root = fixture();
    const example = generateExample({ root });
    expect(example.content).toContain("DATABASE_URL=");
    const types = generateTypes({ root });
    expect(types.content).toContain("export interface Env");
    expect(types.content).toContain("PORT: number");
  });

  it("diffs env and example keys", () => {
    const root = fixture();
    const result = diffEnv({ root });
    expect(result.ok).toBe(true);
    expect(result.missing).toEqual([]);
    expect(result.extra).toEqual([]);
  });

  it("infers a schema from an env file without copying values", () => {
    const root = mkdtempSync(join(tmpdir(), "envsentinel-mcp-init-"));
    writeFileSync(
      join(root, ".env"),
      "# HTTP port\nPORT=3000\nDATABASE_URL=postgres://user:pass@localhost:5432/app\nEMPTY=\n",
    );

    const result = initSchema({ root, name: "demo" });
    expect(result.env).toBe(".env");
    const schema = JSON.parse(result.content) as {
      name: string;
      fields: Record<string, Record<string, unknown>>;
    };
    expect(schema.name).toBe("demo");
    expect(schema.fields.PORT).toMatchObject({ type: "number", required: true, description: "HTTP port" });
    expect(schema.fields.DATABASE_URL).toMatchObject({ type: "url", required: true });
    expect(schema.fields.EMPTY).toMatchObject({ type: "string", required: false });
    // A real value must never land in the schema that gets committed.
    expect(result.content).not.toContain("postgres://user:pass");
    expect(result.content).not.toContain("3000");
  });

  it("uses the package name for an inferred schema and rejects a missing env file", () => {
    const root = mkdtempSync(join(tmpdir(), "envsentinel-mcp-init-name-"));
    writeFileSync(join(root, "package.json"), JSON.stringify({ name: "my-app" }));
    writeFileSync(join(root, ".env"), "A=1\n");
    expect(JSON.parse(initSchema({ root }).content).name).toBe("my-app");
    expect(() => initSchema({ root, env: "nope.env" })).toThrow(/missing nope\.env/);
  });

  it("creates an MCP server with tools registered", () => {
    const server = createMcpServer();
    expect(typeof server.connect).toBe("function");
    expect(typeof server.close).toBe("function");
  });
});

describe("envsentinel mcp tool edges", () => {
  it("fills missing keys from process.env only when strictFile is false", () => {
    const root = mkdtempSync(join(tmpdir(), "envsentinel-mcp-os-"));
    const key = "ENVSENTINEL_EDGE_FROM_OS";
    writeFileSync(
      join(root, "env.schema.json"),
      JSON.stringify({ fields: { [key]: { type: "string", required: true } } }),
    );
    writeFileSync(join(root, ".env"), "");
    const previous = process.env[key];
    process.env[key] = "from-os";
    try {
      expect(validateEnvironment({ root }).ok).toBe(false);
      expect(validateEnvironment({ root, strictFile: true }).ok).toBe(false);
      expect(validateEnvironment({ root, strictFile: false }).ok).toBe(true);
    } finally {
      if (previous === undefined) delete process.env[key];
      else process.env[key] = previous;
    }
  });

  it("turns --strict unknown keys into an error issue", () => {
    const root = fixture();
    writeFileSync(
      join(root, ".env"),
      "PORT=4000\nDATABASE_URL=https://db.local\nUNKNOWN=1\n",
    );

    const result = validateEnvironment({ root, strict: true });
    expect(result.ok).toBe(false);
    expect(result.issues.some((issue) => issue.key === "--strict")).toBe(true);
  });

  it("reports duplicate assignments and escalates them under strict", () => {
    const root = mkdtempSync(join(tmpdir(), "envsentinel-mcp-duplicate-"));
    writeFileSync(join(root, "env.schema.json"), JSON.stringify({ fields: { A: { type: "number" } } }));
    writeFileSync(join(root, ".env"), "A=1\nA=2\n");

    const result = validateEnvironment({ root });
    expect(result.ok).toBe(true);
    expect(result.issues.some((issue) => issue.key === "A" && issue.severity === "warning")).toBe(true);

    const strict = validateEnvironment({ root, strict: true });
    expect(strict.ok).toBe(false);
    expect(strict.issues.some((issue) => issue.key === "--strict")).toBe(true);
  });

  it("reports unreadable env lines and escalates them under strict", () => {
    const root = mkdtempSync(join(tmpdir(), "envsentinel-mcp-unreadable-"));
    writeFileSync(join(root, "env.schema.json"), JSON.stringify({ fields: { A: { type: "string", required: false } } }));
    writeFileSync(join(root, ".env"), "A=1\nKEY: value\n");

    const result = validateEnvironment({ root });
    expect(result.ok).toBe(true);
    expect(result.issues).toContainEqual({
      key: "<line 2>",
      message: 'not an assignment (no "=")',
      severity: "warning",
      line: 2,
    });
    expect(result.issues).not.toContainEqual(expect.objectContaining({ message: expect.stringContaining("KEY: value") }));

    const strict = validateEnvironment({ root, strict: true });
    expect(strict.ok).toBe(false);
    expect(strict.issues.some((issue) => issue.key === "--strict")).toBe(true);
  });

  it("loads an explicit schema path", () => {
    const root = mkdtempSync(join(tmpdir(), "envsentinel-mcp-schema-"));
    writeFileSync(
      join(root, "custom.schema.json"),
      JSON.stringify({ fields: { A: { type: "string", required: false } } }),
    );

    const result = validateEnvironment({ root, schema: "custom.schema.json" });
    expect(result.schema).toBe("custom.schema.json");
    expect(result.ok).toBe(true);
    expect(generateExample({ root, schema: "custom.schema.json" }).schema).toBe("custom.schema.json");
  });

  it("throws when no schema exists", () => {
    const root = mkdtempSync(join(tmpdir(), "envsentinel-mcp-noschema-"));
    expect(() => validateEnvironment({ root })).toThrow(/schema not found/);
  });

  it("truncates scan results at the limit but reports the full count", () => {
    const secret = ["sk-", "abcdefghijklmnopqrstuvwxyz123456"].join("");
    const text = `A=${secret}\nB=${secret}\nC=${secret}\n`;

    const limited = scanSecrets({ text, limit: 2 });
    expect(limited.count).toBe(3);
    expect(limited.truncated).toBe(true);
    expect(limited.leaks).toHaveLength(2);

    expect(scanSecrets({ text, limit: 0 }).leaks).toHaveLength(1);
  });

  it("throws when the example file is missing", () => {
    const root = mkdtempSync(join(tmpdir(), "envsentinel-mcp-diff-"));
    expect(() => diffEnv({ root })).toThrow(/missing \.env\.example/);
  });

  it("reports extra keys but keeps ok true when nothing is missing", () => {
    const root = mkdtempSync(join(tmpdir(), "envsentinel-mcp-extra-"));
    writeFileSync(join(root, ".env.example"), "A=1\nB=2\n");
    writeFileSync(join(root, ".env"), "A=1\nB=2\nC=3\n");

    const result = diffEnv({ root });
    expect(result.ok).toBe(true);
    expect(result.missing).toEqual([]);
    expect(result.extra).toEqual(["C"]);
  });
});

describe("envsentinel mcp expansion", () => {
  function expandable(): string {
    const root = mkdtempSync(join(tmpdir(), "envsentinel-mcp-expand-"));
    writeFileSync(
      join(root, "env.schema.json"),
      JSON.stringify({
        fields: {
          PORT: { type: "number" },
          BASE_PORT: { type: "number", required: false },
        },
      }),
    );
    writeFileSync(join(root, ".env"), "BASE_PORT=4000\nPORT=${BASE_PORT}\n");
    return root;
  }

  it("expands references when asked, like check --expand", () => {
    const root = expandable();
    expect(validateEnvironment({ root }).ok).toBe(false);

    const result = validateEnvironment({ root, expand: true });
    expect(result.ok).toBe(true);
    expect(result.variables).toBe(2);
    expect(JSON.stringify(result)).not.toContain("4000");
  });

  it("reports undefined references without a value and respects strictFile", () => {
    const root = mkdtempSync(join(tmpdir(), "envsentinel-mcp-expand-os-"));
    const key = "ENVSENTINEL_MCP_EXPAND_OS";
    writeFileSync(
      join(root, "env.schema.json"),
      JSON.stringify({ fields: { [key]: { type: "string" } } }),
    );
    writeFileSync(join(root, ".env"), `${key}=\${${key}}\n`);
    const previous = process.env[key];
    process.env[key] = "from-os";
    try {
      // MCP defaults to strictFile: process.env is not consulted.
      const strict = validateEnvironment({ root, expand: true });
      expect(strict.ok).toBe(false);
      expect(strict.issues).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            key,
            message: `undefined variable (${key})`,
            severity: "warning",
          }),
        ]),
      );
      expect(validateEnvironment({ root, expand: true, strictFile: false }).ok).toBe(true);
    } finally {
      if (previous === undefined) delete process.env[key];
      else process.env[key] = previous;
    }
  });
});

describe("envsentinel mcp doctor", () => {
  it("reports a healthy project with one check per area", () => {
    const root = mkdtempSync(join(tmpdir(), "envsentinel-mcp-doctor-"));
    writeFileSync(
      join(root, "env.schema.json"),
      JSON.stringify({ fields: { PORT: { type: "number", default: "3000" } } }),
    );
    writeFileSync(join(root, ".env"), "PORT=4000\n");
    writeFileSync(join(root, ".env.example"), generateExample({ root }).content);
    writeFileSync(join(root, "env.d.ts"), generateTypes({ root }).content);
    const report = doctorProject({ root });
    expect(report.ok).toBe(true);
    expect(report.checks.map((check) => check.id)).toEqual([
      "schema",
      "env",
      "validate",
      "git",
      "example",
      "types",
    ]);
    expect(report.checks.filter((check) => check.status !== "skipped").every((check) => check.status === "ok")).toBe(true);
    expect(JSON.stringify(report)).not.toContain("4000");
  });

  it("reports a broken project instead of throwing", () => {
    const root = mkdtempSync(join(tmpdir(), "envsentinel-mcp-doctor-broken-"));
    const report = doctorProject({ root });
    expect(report.ok).toBe(false);
    expect(report.checks.find((check) => check.id === "schema")?.status).toBe("error");
    expect(report.checks.find((check) => check.id === "env")?.status).toBe("warn");
    expect(report.checks.find((check) => check.id === "validate")?.status).toBe("skipped");
    // strict turns the missing-env warning into a failure as well
    expect(doctorProject({ root, strict: true }).ok).toBe(false);
  });

  it("scans for leaks only when asked and never returns the value", () => {
    const root = fixture();
    expect(doctorProject({ root }).checks.some((check) => check.id === "scan")).toBe(false);
    const report = doctorProject({ root, scan: true });
    const scan = report.checks.find((check) => check.id === "scan");
    expect(scan?.status).toBe("error");
    expect(scan?.details?.join("\n")).toContain("leak.env");
    expect(JSON.stringify(report)).not.toContain(FAKE_OPENAI_KEY);
  });
});
