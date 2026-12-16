import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { run } from "../src/cli.js";
import { scanSecrets } from "../src/mcp-tools.js";
import { looksHighEntropy, looksLikeSecretKey, scanText } from "../src/scan.js";
import { FAKE_OPENAI_KEY } from "./fixtures.js";

// Assembled at runtime: this file is scanned by `envsentinel scan .` too.
const RANDOM = ["aB3d", "E5gH", "7jK9", "mN1p", "Q4sT", "6vW8", "yZ0c", "F2hJ"].join("");

describe("entropy heuristic", () => {
  it("is off by default", () => {
    expect(scanText("app.env", `API_KEY=${RANDOM}\n`)).toEqual([]);
    expect(scanText("app.env", `API_KEY=${RANDOM}\n`, { entropy: false })).toEqual([]);
  });

  it("flags a random-looking value assigned to a credential key", () => {
    const leaks = scanText("app.env", `API_KEY=${RANDOM}\n`, { entropy: true });
    expect(leaks).toHaveLength(1);
    expect(leaks[0]).toMatchObject({ file: "app.env", line: 1, kind: "high-entropy-string", key: "API_KEY" });
  });

  it("reads quoted and commented-out assignments", () => {
    expect(scanText("app.env", `SIGNING_SECRET="${RANDOM}"\n`, { entropy: true })[0]?.kind).toBe("high-entropy-string");
    expect(scanText("app.env", `# GITHUB_TOKEN=${RANDOM}\n`, { entropy: true })[0]?.key).toBe("GITHUB_TOKEN");
    expect(scanText("app.env", `export DB_PASSWORD=${RANDOM}\n`, { entropy: true })[0]?.key).toBe("DB_PASSWORD");
  });

  it("does not flag placeholders, references, filler, or non-credential keys", () => {
    const lines = [
      `API_KEY=your-api-key-goes-here-1234567890`,
      `API_KEY=change-me-change-me-change-me`,
      `API_KEY=\${SOME_GENERATED_TOKEN}`,
      `API_KEY=<your-key>`,
      `API_KEY=abc123`,
      `API_KEY=${"a".repeat(40)}`,
      `API_KEY=abcdefghijklmnopqrstuvwxyz012345`,
      `NAME=${RANDOM}`,
      `DESCRIPTION=${RANDOM}`,
      // A path is a reference to a secret, not the secret itself.
      `PRIVATE_KEY=/home/dev/.ssh/id_rsa`,
      `TOKEN_PATH=${["C:", "keys", "server.pem"].join("\\")}`,
      `AUTH_SECRET_FILE=./config/credentials.json`,
      `API_KEY=~/secrets/production.json`,
    ];
    for (const line of lines) {
      expect(scanText("app.env", `${line}\n`, { entropy: true }), line).toEqual([]);
    }
  });

  it("does not report a line twice when a provider pattern already matched", () => {
    const leaks = scanText("app.env", `OPENAI_API_KEY=${FAKE_OPENAI_KEY}\n`, { entropy: true });
    expect(leaks.map((leak) => leak.kind)).toEqual(["openai-key"]);
  });

  it("exposes the heuristics it uses", () => {
    expect(looksLikeSecretKey("API_KEY")).toBe(true);
    expect(looksLikeSecretKey("GITHUB_TOKEN")).toBe(true);
    expect(looksLikeSecretKey("DATABASE_URL")).toBe(false);
    expect(looksLikeSecretKey("PORT")).toBe(false);
    expect(looksHighEntropy(RANDOM)).toBe(true);
    expect(looksHighEntropy("short")).toBe(false);
  });

  it("is available through the MCP scan_secrets tool without leaking the fingerprint", () => {
    const output = scanSecrets({ text: `API_KEY=${RANDOM}\n`, entropy: true });
    expect(output.leaks).toEqual([{ file: "<text>", line: 1, kind: "high-entropy-string", key: "API_KEY" }]);
    expect(JSON.stringify(output)).not.toContain("fingerprint");
  });

  it("is available through the CLI", () => {
    const dir = mkdtempSync(join(tmpdir(), "envsentinel-entropy-"));
    writeFileSync(join(dir, "app.env"), `API_KEY=${RANDOM}\n`);
    const logs: string[] = [];
    const origLog = console.log;
    console.log = (msg?: unknown) => logs.push(String(msg ?? ""));
    try {
      expect(run(["scan", "--json"], dir)).toBe(0);
      expect(run(["scan", "--entropy", "--json"], dir)).toBe(1);
    } finally {
      console.log = origLog;
    }
    const report = JSON.parse(logs.at(-1) as string);
    expect(report.leaks[0]).toMatchObject({ file: "app.env", kind: "high-entropy-string", key: "API_KEY" });
  });
});
