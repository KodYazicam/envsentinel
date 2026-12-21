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
// A URL-embedded password, assembled for the same reason.
const URL_PASSWORD = ["s3cr3t", "P@ss", "w0rd"].join("");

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

  it("reads assignments from lone-CR lines", () => {
    const leaks = scanText("app.env", `SAFE=1\rAPI_KEY=${RANDOM}\r`, { entropy: true });
    expect(leaks).toHaveLength(1);
    expect(leaks[0]).toMatchObject({ line: 2, kind: "high-entropy-string", key: "API_KEY" });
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
      `AUTH_SECRET_FILE=config/credentials.json`,
      `SIGNING_KEY=certs/signing-key.pem`,
      `PRIVATE_KEY=${String.raw`\\fileserver\keys\production.pem`}`,
    ];
    for (const line of lines) {
      expect(scanText("app.env", `${line}\n`, { entropy: true }), line).toEqual([]);
    }
  });

  it("still flags a random token that happens to contain a slash", () => {
    const token = `${RANDOM.slice(0, 12)}/${RANDOM.slice(12)}`;
    expect(looksHighEntropy(token)).toBe(true);
    expect(scanText("app.env", `API_KEY=${token}\n`, { entropy: true })).toHaveLength(1);
  });

  it("does not report a line twice when a provider pattern already matched", () => {
    const leaks = scanText("app.env", `OPENAI_API_KEY=${FAKE_OPENAI_KEY}\n`, { entropy: true });
    expect(leaks.map((leak) => leak.kind)).toEqual(["openai-key"]);
  });

  it("flags a password embedded in a URL value whatever the key is called", () => {
    const lines = [
      `DATABASE_URL=postgres://admin:${URL_PASSWORD}@db.example.com:5432/app`,
      `REDIS_URL=redis://:${URL_PASSWORD}@cache.internal:6379`,
      `SMTP_URL=smtp://mailer:${URL_PASSWORD}@mail.example.com:587`,
      `MONGO_URI=mongodb+srv://dbuser:${URL_PASSWORD}@cluster0.mongodb.net/prod`,
    ];
    for (const line of lines) {
      const leaks = scanText("app.env", `${line}\n`, { entropy: true });
      expect(leaks, line).toHaveLength(1);
      expect(leaks[0].kind, line).toBe("url-credentials");
    }
  });

  it("keeps URL placeholders and password-less URLs quiet", () => {
    const lines = [
      `DATABASE_URL=postgres://user:password@localhost/db`,
      `DATABASE_URL=postgres://user:pass@localhost/db`,
      `API_URL=https://example.com/path`,
      `GIT_URL=https://git@github.com/KodYazicam/envsentinel.git`,
      `REDIS_URL=redis://localhost:6379`,
      "SMTP_URL=smtp://mailer:${SMTP_PASSWORD}@mail.example.com:587",
      `AMQP_URL=amqp://guest:guest@rabbit:5672`,
    ];
    for (const line of lines) {
      expect(scanText("app.env", `${line}\n`, { entropy: true }), line).toEqual([]);
    }
  });

  it("only reports URL credentials with --entropy", () => {
    expect(scanText("app.env", `DATABASE_URL=postgres://admin:${URL_PASSWORD}@db:5432/app\n`)).toEqual([]);
  });

  it("reports URL credentials from structured assignments", () => {
    const yaml = scanText("app.yaml", `database_url: postgres://admin:${URL_PASSWORD}@db:5432/app\n`, { entropy: true });
    expect(yaml[0]).toMatchObject({ kind: "url-credentials", key: "database_url" });
    const json = scanText("app.json", `{"database_url": "postgres://admin:${URL_PASSWORD}@db:5432/app"}\n`, { entropy: true });
    expect(json[0]).toMatchObject({ kind: "url-credentials", key: "database_url" });
  });

  it("does not report a URL twice when a provider pattern already matched", () => {
    const token = ["ghp_", "abcdefghijklmnopqrstuvwxyz", "0123456789"].join("");
    const leaks = scanText("app.env", `GIT_URL=https://user:${token}@github.com/x/y.git\n`, { entropy: true });
    expect(leaks.map((leak) => leak.kind)).toEqual(["github-token"]);
  });

  it("reads structured assignments from JSON, YAML, and TOML", () => {
    const lines = [
      `db_password: ${RANDOM}`,
      `"api_key": "${RANDOM}",`,
      `api.key = "${RANDOM}"`,
      `- signing_secret: '${RANDOM}'`,
      `spring.datasource.password: ${RANDOM}`,
      `{"user": "x", "auth_token": "${RANDOM}"}`,
    ];
    for (const line of lines) {
      const leaks = scanText("app.yaml", `${line}\n`, { entropy: true });
      expect(leaks, line).toHaveLength(1);
      expect(leaks[0].kind, line).toBe("high-entropy-string");
    }
  });

  it("does not read ordinary structured lines as secret assignments", () => {
    const lines = [
      `time: 12:30:45`,
      `color: "#ff00aa"`,
      `note: this line is only prose`,
      `password: change-me`,
      `api_key: \${API_KEY}`,
      `token: \${{ secrets.TOKEN }}`,
      `url: https://example.com/path?a=b`,
      `PORT: 3000`,
    ];
    for (const line of lines) {
      expect(scanText("app.yaml", `${line}\n`, { entropy: true }), line).toEqual([]);
    }
  });

  it("reads structured assignments with long whitespace runs", () => {
    const spaced = " ".repeat(2000);
    expect(scanText("app.yaml", `api_key:${spaced}${RANDOM}\n`, { entropy: true })[0]).toMatchObject({
      kind: "high-entropy-string",
      key: "api_key",
    });
    expect(scanText("app.toml", `- api_key${spaced}=${spaced}"${RANDOM}"\n`, { entropy: true })[0]).toMatchObject({
      kind: "high-entropy-string",
      key: "api_key",
    });
    // Not an assignment: the whitespace run must not turn into a backtracking
    // blowup on a long line (the regex this replaced was quadratic).
    expect(scanText("notes.txt", `A${spaced}x\n`, { entropy: true })).toEqual([]);
  });

  it("attributes the variable name of a structured assignment", () => {
    const token = ["ghp_", "abcdefghijklmnopqrstuvwxyz", "0123456789"].join("");
    expect(scanText("config.yaml", `github_token: ${token}\n`)[0]).toMatchObject({
      kind: "github-token",
      key: "github_token",
    });
    expect(scanText("config.json", `{"x-api-key": "${token}"}\n`)[0]?.key).toBe("x-api-key");
  });

  it("never echoes a key that is itself a secret", () => {
    const token = ["sk-", RANDOM].join("");
    // A map keyed by a token: the key is context, and echoing it would print
    // the secret in every output format (and persist it in a baseline).
    expect(scanText("leak.json", `{"${token}": "v"}\n`)[0]).toMatchObject({
      kind: "openai-key",
    });
    expect(scanText("leak.json", `{"${token}": "v"}\n`)[0]?.key).toBeUndefined();
    expect(scanText("leak.yaml", `${token}: v\n`)[0]?.key).toBeUndefined();
    // A key that embeds a random-looking token no provider pattern matches at
    // that position is dropped by the entropy guard too.
    expect(scanText("leak.env", `MY_${token}=${token}\n`)[0]?.key).toBeUndefined();
    // The plain key next to a URL password is still attributed.
    expect(
      scanText("app.yaml", `database_url: postgres://admin:${URL_PASSWORD}@db:5432/app\n`, {
        entropy: true,
      })[0],
    ).toMatchObject({ kind: "url-credentials", key: "database_url" });
  });

  it("never echoes a key that is a token split by separators", () => {
    // Each slice is short enough that the 20-character entropy floor skips it,
    // but the whole is still a random token: mixed case plus digits is what a
    // base64 slice looks like, unlike a variable-name word.
    const token = ["Qm9w3xkP", "8vTnL2rW", "cY7hJdF5", "sGaU2bNe"].join("_");
    expect(scanText("leak.json", `{"${token}": "v"}\n`)[0]?.key).toBeUndefined();
    // An ordinary long key is still attributed.
    expect(
      scanText("app.env", `MY_LONG_TOKEN_NAME_FOR_THE_DATABASE=${RANDOM}\n`, { entropy: true })[0]
        ?.key,
    ).toBe("MY_LONG_TOKEN_NAME_FOR_THE_DATABASE");
  });

  it("never echoes a key whose embedded token is split by its own separators", () => {
    // The slices are letters-only or digits-only, so none of them looks like a
    // random token on its own and the entropy guard keeps the key; the
    // re-joined token still matches the provider pattern.
    const token = ["xoxb", "123456789012", "123456789012", "AbCdEfGhIjKlMnOpQrStUvWx"].join("-");
    const leak = scanText("leak.env", `PREFIX_${token}_END=${token}\n`)[0];
    expect(leak).toMatchObject({ kind: "slack-token" });
    expect(leak?.key).toBeUndefined();
  });

  it("recognizes credential words between any separator", () => {
    expect(looksLikeSecretKey("spring.datasource.password")).toBe(true);
    expect(looksLikeSecretKey("x-api-key")).toBe(true);
    expect(looksLikeSecretKey("db.secret")).toBe(true);
    expect(looksLikeSecretKey("PASSWORD_MIN_LENGTH")).toBe(true);
    expect(looksLikeSecretKey("TOKENIZER_PATH")).toBe(false);
    expect(looksLikeSecretKey("AUTHOR")).toBe(false);
    expect(looksLikeSecretKey("monkey")).toBe(false);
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
