import { mkdtempSync, writeFileSync, readFileSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";
import { parseEnv, parseEnvDocument, parseEnvEntries, duplicateKeys, stringifyEnv } from "../src/parse.js";
import { walkScanFiles } from "../src/project.js";
import { validateEnv, typesFromSchema, exampleFromSchema, parseSchema, type EnvSchema } from "../src/schema.js";
import { scanText, diffExample } from "../src/scan.js";
import { run } from "../src/cli.js";
import { invokedDirectly } from "../src/main.js";
import { FAKE_OPENAI_KEY } from "./fixtures.js";

const schema: EnvSchema = {
  name: "demo",
  fields: {
    PORT: { type: "number", default: "3000", description: "HTTP port" },
    DATABASE_URL: { type: "url", required: true },
    NODE_ENV: { type: "enum", values: ["development", "test", "production"] },
    DEBUG: { type: "boolean", required: false },
  },
};

describe("parseEnv", () => {
  it("parses quotes, export, and comments", () => {
    const env = parseEnv(`
# comment
export FOO=bar
BAZ="hello world" # trailing
EMPTY=
BAD
`);
    expect(env.FOO).toBe("bar");
    expect(env.BAZ).toBe("hello world");
    expect(env.EMPTY).toBe("");
  });

  it("only strips inline comments after whitespace", () => {
    const env = parseEnv('A=value#fragment\nB=value # comment\nC="quoted # kept" # comment\n');
    expect(env.A).toBe("value#fragment");
    expect(env.B).toBe("value");
    expect(env.C).toBe("quoted # kept");
  });

  it("parses multi-line double-quoted values", () => {
    const begin = ["-----BEGIN", "RSA PRIVATE KEY-----"].join(" ");
    const end = ["-----END", "RSA PRIVATE KEY-----"].join(" ");
    const pem = `${begin}\nMIIEpAIBAAKCAQEA\n${end}`;
    const env = parseEnv(`PRIVATE_KEY="${pem}"\nAFTER=1\n`);
    expect(env.PRIVATE_KEY).toBe(pem);
    expect(env.AFTER).toBe("1");
  });

  it("parses multi-line single-quoted values literally", () => {
    const env = parseEnv(`CREDS='{\n  "a": 1,\n  "path": "C:\\\\dir"\n}'\nNEXT=x\n`);
    expect(env.CREDS).toBe('{\n  "a": 1,\n  "path": "C:\\\\dir"\n}');
    expect(env.NEXT).toBe("x");
  });

  it("keeps comments and assignments inside a multi-line value", () => {
    const env = parseEnv(`A="line1\n# not a comment\nB=not-an-assignment\nline4"\nB=real\n`);
    expect(env.A).toBe("line1\n# not a comment\nB=not-an-assignment\nline4");
    expect(env.B).toBe("real");
  });

  it("handles CRLF and escapes across lines", () => {
    const env = parseEnv('A="one\\r\\ntwo"\r\nB=2\r\nC="end\\\nslash"\r\n');
    expect(env.A).toBe("one\r\ntwo");
    expect(env.B).toBe("2");
    // A backslash before a physical newline is not a known escape: it stays.
    expect(env.C).toBe("end\\\nslash");
  });

  it("splits CR-only line endings too", () => {
    // A classic Mac file (a lone CR, no LF) is not one giant assignment.
    expect(parseEnv('A=1\rB="two words"\rC=3\r')).toEqual({ A: "1", B: "two words", C: "3" });
    expect(parseEnvEntries("A=1\r# note\rB=2\r")).toEqual([
      { key: "A", value: "1", line: 1 },
      { key: "B", value: "2", line: 3, description: "note" },
    ]);
  });

  it("keeps the backslash of an unknown escape in a double-quoted value", () => {
    const env = parseEnv('WIN_PATH="C:\\Users\\me"\nREGEX="\\d+"\nKNOWN="\\n\\t\\"\\\\"\n');
    expect(env.WIN_PATH).toBe("C:\\Users\\me");
    expect(env.REGEX).toBe("\\d+");
    expect(env.KNOWN).toBe('\n\t"\\');
  });

  it("ignores a comment after the closing quote of a multi-line value", () => {
    expect(parseEnv('A="x\ny" # trailing\n').A).toBe("x\ny");
  });

  it("keeps trailing whitespace inside a multi-line quoted value", () => {
    // Only the first line was affected: it used to be trimmed before the
    // quote was even seen.
    expect(parseEnv('A="line1   \nline2"').A).toBe("line1   \nline2");
    expect(parseEnv('A="x\t\ny"').A).toBe("x\t\ny");
    expect(parseEnv('export A="x  \ny"').A).toBe("x  \ny");
    expect(parseEnv('A="x   "').A).toBe("x   ");
    // An unquoted value is still trimmed at both ends.
    expect(parseEnv("A=value   \n").A).toBe("value");
  });

  it("keeps an unterminated multi-line quote as raw text", () => {
    const env = parseEnv('A="one\ntwo\nB=3\n');
    expect(Object.keys(env)).toEqual(["A"]);
    expect(env.A).toContain('"one\ntwo');
    expect(env.A).toContain("B=3");
  });

  it("stays linear for a large unterminated quote", () => {
    const lines = Array.from({ length: 30_000 }, (_, i) => `line ${i} ${"x".repeat(40)}`);
    const env = parseEnv(`A="${lines.join("\n")}`);
    expect(env.A.length).toBeGreaterThan(lines.join("\n").length);
  });

  it("accepts any whitespace after export", () => {
    expect(parseEnv("export\tA=1\nexport  B=2\nexport C=3\n")).toEqual({ A: "1", B: "2", C: "3" });
  });

  it("ignores invalid assignment keys and keeps an unterminated quoted value raw", () => {
    expect(parseEnv("1BAD=x\nBAD-KEY=y\nGOOD=1\n")).toEqual({ GOOD: "1" });
    // The trailing backslash escapes nothing, but the quote never closes, so
    // the raw value (including the opening quote) is kept.
    expect(parseEnv('A="abc\\')).toEqual({ A: '"abc\\' });
  });

  it("reports unreadable lines by number and reason, never by content", () => {
    const source = [
      "# comment",
      "GOOD=1",
      "KEY: value",
      "BAD-KEY=x",
      "1BAD=x",
      "=x",
      "just some text",
      'MULTI="line1',
      "not an assignment inside the quote",
      'line3"',
      "AFTER=2",
    ].join("\n");
    const document = parseEnvDocument(source);
    expect(document.entries.map((entry) => entry.key)).toEqual(["GOOD", "MULTI", "AFTER"]);
    expect(document.skipped).toEqual([
      { line: 3, reason: 'not an assignment (no "=")' },
      { line: 4, reason: "invalid variable name" },
      { line: 5, reason: "invalid variable name" },
      { line: 6, reason: 'missing variable name before "="' },
      { line: 7, reason: 'not an assignment (no "=")' },
    ]);
    // The line content is never part of the report.
    const reported = JSON.stringify(document.skipped);
    for (const content of ["KEY: value", "BAD-KEY", "1BAD", "just some text"]) {
      expect(reported).not.toContain(content);
    }
  });

  it("strips a leading UTF-8 BOM instead of losing the first key", () => {
    const env = parseEnv("\uFEFFAPI_URL=https://example.com\nPORT=3000\n");
    expect(env).toEqual({ API_URL: "https://example.com", PORT: "3000" });
    expect(parseEnv("\uFEFF")).toEqual({});
  });

  it("reports duplicate keys while keeping the last value", () => {
    const source = "A=1\nB=2\nA=3\nC=4\nA=5\n";
    expect(parseEnv(source)).toEqual({ A: "5", B: "2", C: "4" });
    expect(duplicateKeys(parseEnvEntries(source))).toEqual([{ key: "A", count: 3 }]);
    expect(duplicateKeys(parseEnvEntries("A=1\nB=2\n"))).toEqual([]);
  });
});

describe("stringifyEnv", () => {
  it("quotes whitespace and escapes double quotes", () => {
    expect(stringifyEnv({ A: "plain", B: "hello world", C: 'has"quote' })).toBe(
      'A=plain\nB="hello world"\nC="has\\"quote"',
    );
  });

  it("escapes newline values and rejects keys that could inject an assignment", () => {
    expect(parseEnv(stringifyEnv({ TOKEN: "safe\nINJECTED=1" }))).toEqual({ TOKEN: "safe\nINJECTED=1" });
    expect(parseEnv(stringifyEnv({ TOKEN: "safe\rINJECTED=1" }))).toEqual({ TOKEN: "safe\rINJECTED=1" });
    expect(stringifyEnv({ TOKEN: "safe\nINJECTED=1" })).not.toMatch(/^INJECTED=/m);
    expect(() => stringifyEnv({ "SAFE\nINJECTED": "1" })).toThrow(/invalid environment variable name/);
    expect(() => stringifyEnv({ "BAD-NAME": "1" })).toThrow(/invalid environment variable name/);
    expect(parseEnv(stringifyEnv({ TOKEN: "safe value" })).TOKEN).toBe("safe value");
  });
});

describe("validateEnv", () => {
  it("coerces types and reports missing keys", () => {
    const result = validateEnv(
      { PORT: "8080", DATABASE_URL: "https://db.example", NODE_ENV: "test" },
      schema,
    );
    expect(result.ok).toBe(true);
    expect(result.values.PORT).toBe(8080);
    expect(result.values.NODE_ENV).toBe("test");
  });

  it("accepts postgres connection strings as urls", () => {
    const result = validateEnv(
      {
        PORT: "8080",
        DATABASE_URL: "postgres://user:pass@localhost:5432/app",
        NODE_ENV: "test",
      },
      schema,
    );
    expect(result.ok).toBe(true);
  });

  it("accepts path-based sqlite urls but still requires a host for network urls", () => {
    const urlSchema: EnvSchema = { fields: { DB: { type: "url", required: true } } };
    expect(validateEnv({ DB: "sqlite:./app.db" }, urlSchema).ok).toBe(true);
    expect(validateEnv({ DB: "sqlite::memory:" }, urlSchema).ok).toBe(true);
    expect(validateEnv({ DB: "sqlite:///var/lib/app.db" }, urlSchema).ok).toBe(true);
    expect(validateEnv({ DB: "sqlite:" }, urlSchema).ok).toBe(false);
    expect(validateEnv({ DB: "https:" }, urlSchema).ok).toBe(false);
  });

  it("rejects url values that only parse after stripping whitespace or newlines", () => {
    const urlSchema: EnvSchema = { fields: { DB: { type: "url" } } };
    // new URL() silently cleans these up; the raw value is what gets stored.
    for (const bad of [
      " https://example.com ",
      "\thttps://example.com",
      "https://example.com\n",
      "https://exa\nmple.com",
    ]) {
      const result = validateEnv({ DB: bad }, urlSchema);
      expect(result.ok, JSON.stringify(bad)).toBe(false);
      expect(result.issues[0]?.message).toMatch(/control characters or surrounding whitespace/);
    }
    // An interior space is percent-encoded by the parser, not stripped: the raw
    // value stays parseable, so it is still accepted.
    expect(validateEnv({ DB: "https://example.com/a b" }, urlSchema).ok).toBe(true);
  });

  it("reports boolean and hostless-url failures with their reason", () => {
    const typed: EnvSchema = { fields: { FLAG: { type: "boolean" }, DB: { type: "url" } } };
    const result = validateEnv({ FLAG: "maybe", DB: "postgres:///db" }, typed);
    expect(result.ok).toBe(false);
    expect(result.issues.map((issue) => issue.message)).toEqual([
      "not a boolean (use true/false, 1/0, yes/no)",
      "not a url",
    ]);
  });

  it("fails on bad enum and missing url", () => {
    const result = validateEnv({ PORT: "x", NODE_ENV: "staging" }, schema);
    expect(result.ok).toBe(false);
    expect(result.issues.some((i) => i.key === "DATABASE_URL")).toBe(true);
    expect(result.issues.some((i) => i.key === "NODE_ENV")).toBe(true);
  });

  it("validates email fields without regex backtracking", () => {
    const emailSchema: EnvSchema = { fields: { EMAIL: { type: "email", required: true } } };
    expect(validateEnv({ EMAIL: "dev@example.com" }, emailSchema).ok).toBe(true);
    for (const bad of [
      "dev@",
      "@example.com",
      "dev@@example.com",
      "dev@example",
      "dev @example.com",
      "dev@example..com",
      `${"a".repeat(65)}@example.com`,
    ]) {
      expect(validateEnv({ EMAIL: bad }, emailSchema).ok).toBe(false);
    }
  });
});

describe("codegen", () => {
  it("emits types and example", () => {
    const types = typesFromSchema(schema);
    expect(types).toContain("PORT: number");
    expect(types).toContain('NODE_ENV: "development" | "test" | "production"');
    expect(types).toContain("interface ProcessEnv");
    expect(types).toContain("PORT?: string");
    expect(exampleFromSchema(schema)).toContain("DATABASE_URL=postgres://user:pass@localhost:5432/app");
  });

  it("completes a sqlite url pattern with a path", () => {
    const example = exampleFromSchema(parseSchema({ fields: { DB: { type: "url", pattern: "^sqlite://" } } }));
    expect(example).toContain("DB=sqlite://localhost:6379/app.db");
  });

  it("generates an example from a later alternative", () => {
    // The first branch of the pattern can never match, so only the second
    // one (`zzz`) can satisfy it; it must not be starved by the first.
    const example = exampleFromSchema(
      parseSchema({ fields: { MODE: { type: "string", pattern: "^(.*a+a$[ab]|zzz)$" } } }),
    );
    expect(example).toContain("MODE=zzz");
  });

  it("keeps an optional field with an empty default optional", () => {
    // check counts an empty value as missing, so an empty default never
    // yields a value: the Env type must not promise one.
    const types = typesFromSchema(
      parseSchema({ fields: { EMPTY: { type: "string", required: false, default: "" } } }),
    );
    const envInterface = types.slice(0, types.indexOf("declare global"));
    expect(envInterface).toContain("EMPTY?: string");
  });

  it("generates an example for an astral class that survives the file", () => {
    // Regression: a class holding an astral character used to be sampled as
    // its two UTF-16 halves. The example was accepted, but writing it encoded
    // the lone surrogate as U+FFFD, so check then rejected the file and
    // example --check stayed stale forever.
    const schema = parseSchema({
      fields: { K: { type: "string", pattern: "b[😀]", minLength: 4, maxLength: 4 } },
    });
    const example = exampleFromSchema(schema);
    expect(Buffer.from(example, "utf8").toString("utf8")).toBe(example);
    expect(validateEnv(parseEnv(example), schema).issues).toEqual([]);
  });

  it("sanitizes an unpaired surrogate in a comment instead of writing a stale file", () => {
    // Same round trip as above, for metadata that is only a comment: the
    // written file holds U+FFFD, so the generated text has to hold it too or
    // example --check never matches again.
    const schema = parseSchema({
      fields: { K: { type: "string", description: "note \uD800 end" } },
    });
    const example = exampleFromSchema(schema);
    expect(example).toContain("# note \uFFFD end");
    expect(Buffer.from(example, "utf8").toString("utf8")).toBe(example);
    const types = typesFromSchema(schema);
    expect(Buffer.from(types, "utf8").toString("utf8")).toBe(types);
  });

  it("uses provider-aware url placeholders", () => {
    const example = exampleFromSchema({
      fields: {
        DATABASE_URL: { type: "url" },
        MYSQL_DATABASE_URL: { type: "url" },
        REDIS_URL: { type: "url" },
        SUPABASE_URL: { type: "url" },
        SENTRY_DSN: { type: "url" },
        OPENAI_BASE_URL: { type: "url" },
        GITHUB_API_URL: { type: "url" },
        STRIPE_API: { type: "url" },
        PLAIN_URL: { type: "url" },
      },
    });
    expect(example).toContain("DATABASE_URL=postgres://user:pass@localhost:5432/app");
    expect(example).toContain("MYSQL_DATABASE_URL=mysql://user:pass@localhost:3306/app");
    expect(example).toContain("REDIS_URL=redis://localhost:6379");
    expect(example).toContain("SUPABASE_URL=https://project.supabase.co");
    expect(example).toContain("SENTRY_DSN=https://public-key@o0.ingest.sentry.io/0");
    expect(example).toContain("OPENAI_BASE_URL=https://api.openai.com/v1");
    expect(example).toContain("GITHUB_API_URL=https://api.github.com");
    expect(example).toContain("STRIPE_API=https://api.stripe.com");
    expect(example).toContain("PLAIN_URL=https://example.com");
  });
});

describe("scan + diff", () => {
  it("does not follow symlinks outside the recursive scan root", () => {
    const root = mkdtempSync(join(tmpdir(), "envsentinel-scan-root-"));
    const outside = mkdtempSync(join(tmpdir(), "envsentinel-scan-outside-"));
    const secret = join(outside, "secret.env");
    writeFileSync(secret, "PRIVATE_KEY=out-of-scope\n");
    symlinkSync(secret, join(root, ".env"));
    symlinkSync(outside, join(root, "linked-dir"), "dir");
    const local = join(root, "local.env");
    writeFileSync(local, "SAFE=value\n");

    expect(walkScanFiles(root)).toEqual([local]);
  });

  it("detects openai keys", () => {
    const leaks = scanText(".env", `OPENAI_API_KEY=${FAKE_OPENAI_KEY}\n`);
    expect(leaks[0]?.kind).toBe("openai-key");
  });

  it("detects google, telegram, npm, and slack webhook leaks", () => {
    const joinSecret = (...parts: string[]) => parts.join("");
    const google = joinSecret("AIza", "SyA1234567890abcdefghijklmnopqrstuv");
    const telegram = joinSecret("123456789", ":", "AAEqwertyuiopasdfghjklzxcvbnm_12345");
    const npm = joinSecret("npm_", "Nkqrstuvwxyz0123456789abcdefghijklmn");
    expect(scanText("conf.env", `G_KEY="${google}"\n`)[0]?.kind).toBe("google-api-key");
    expect(scanText("conf.env", `TG=${telegram}\n`)[0]?.kind).toBe("telegram-bot-token");
    expect(scanText("conf.env", `NPM=${npm}\n`)[0]?.kind).toBe("npm-token");
    const webhook = ["https://hooks.slack.com/services/T00000000", "B11111111", "XXXXXXXXXXXXXXXXXXXXXXXX"].join("/");
    expect(scanText("conf.env", `HOOK=${webhook}\n`)[0]?.kind).toBe("slack-webhook");
  });

  it("splits lone-CR lines like the env parser", () => {
    const key = ["sk-", "abcdefghijklmnopqrstuvwxyz123456"].join("");
    const leaks = scanText("cr.env", `SAFE=1\rTOKEN=${key}\rOTHER=2\r`);
    expect(leaks).toHaveLength(1);
    expect(leaks[0]).toMatchObject({ line: 2, key: "TOKEN" });
    expect(scanText("cr.env", `# envsentinel-ignore-next-line\rTOKEN=${key}\r`)).toEqual([]);
  });

  it("skips example env files", () => {
    const leaks = scanText(".env.example", `OPENAI_API_KEY=${FAKE_OPENAI_KEY}\n`);
    expect(leaks).toEqual([]);
  });

  it("stays linear on a crafted JWT-like line", () => {
    // `-` is a word boundary and part of the token class, so every repetition
    // used to start a fresh attempt that consumed the rest of the line and
    // backtracked: quadratic, minutes on this input. The test timeout is the
    // bound, like the unterminated-quote parser test.
    const line = `K=${"eyJ-".repeat(20_000)}\n`;
    expect(scanText("crafted.env", line)).toEqual([]);
  });

  it("diffs example vs env", () => {
    const d = diffExample(["A", "B"], ["B", "C"]);
    expect(d.missing).toEqual(["A"]);
    expect(d.extra).toEqual(["C"]);
  });
});

describe("secret pattern fixtures", () => {
  const parts = (...values: string[]) => values.join("");
  const slackWebhook = (suffix: string) =>
    ["https:", "", "hooks." + "slack.com", "services", suffix].join("/");
  const positiveFixtures: Array<{ kind: string; value: string }> = [
    { kind: "aws-access-key", value: parts("AKIA", "1234567890ABCDEF") },
    { kind: "aws-access-key", value: parts("ASIA", "1234567890ABCDEF") },
    { kind: "github-token", value: parts("ghp_", "abcdefghijklmnopqrstuvwxyz0123456789") },
    {
      kind: "github-fine-grained",
      value: parts("github_pat_", "abcdefghijklmnopqrstuvwxyz0123456789"),
    },
    { kind: "openai-key", value: parts("sk-", "abcdefghijklmnopqrstuvwxyz123456") },
    { kind: "openai-key", value: parts("sk-", "proj-", "abcdefghijklmnopqrstuvwxyz123456") },
    { kind: "openai-key", value: parts("sk-", "svcacct-", "abcdefghijklmnopqrstuvwxyz123456") },
    { kind: "openai-key", value: parts("sk-", "admin-", "a".repeat(58), "T3BlbkFJ", "b".repeat(58)) },
    { kind: "openrouter-key", value: parts("sk-or-v1-", "a".repeat(64)) },
    { kind: "anthropic-key", value: parts("sk-", "ant-", "abcdefghijklmnopqrstuvwxyz123456") },
    { kind: "groq-key", value: parts("gsk_", "a".repeat(52)) },
    { kind: "perplexity-key", value: parts("pplx-", "a".repeat(48)) },
    { kind: "xai-key", value: parts("xai-", "a".repeat(80)) },
    { kind: "stripe-key", value: parts("sk_", "live_", "abcdefghijklmnopqrstuvwx") },
    { kind: "stripe-webhook", value: parts("wh", "sec_", "abcdefghijklmnopqrstuvwx") },
    { kind: "private-key", value: parts("-----BEGIN ", "RSA PRIVATE KEY", "-----") },
    { kind: "age-secret-key", value: parts("AGE-SECRET-KEY-1", "Q".repeat(58)) },
    { kind: "slack-token", value: parts("xoxb-", "123456789012") },
    { kind: "slack-token", value: parts("xoxe-", "1-", "123456789012") },
    { kind: "slack-webhook", value: slackWebhook("T00000000/B11111111/XXXXXXXXXXXXXXXXXXXXXXXX") },
    {
      kind: "discord-webhook",
      value: ["https:", "", "discord.com", "api", "webhooks", "123456789012345678", "a".repeat(68)].join("/"),
    },
    {
      kind: "discord-bot-token",
      value: parts("M", "a".repeat(23), ".", "b".repeat(6), ".", "c".repeat(27)),
    },
    { kind: "google-api-key", value: parts("AIza", "SyA1234567890abcdefghijklmnopqrstuv") },
    { kind: "google-oauth-client-secret", value: parts("GOCSPX-", "a".repeat(28)) },
    {
      kind: "telegram-bot-token",
      value: parts("123456789", ":", "AAEqwertyuiopasdfghjklzxcvbnm_12345"),
    },
    { kind: "npm-token", value: parts("npm_", "Nkqrstuvwxyz0123456789abcdefghijklmn") },
    { kind: "gitlab-token", value: parts("glpat-", "abcdefghijklmnopqrst") },
    { kind: "gitlab-runner-token", value: parts("glrt-", "abcdefghijklmnopqrst") },
    { kind: "huggingface-token", value: parts("hf_", "abcdefghijklmnopqrstuvwxyz0123456789") },
    { kind: "digitalocean-token", value: parts("dop_v1_", "a".repeat(64)) },
    { kind: "sendgrid-key", value: parts("SG.", "a".repeat(22), ".", "b".repeat(43)) },
    { kind: "shopify-token", value: parts("shpat_", "a".repeat(32)) },
    { kind: "shopify-token", value: parts("shpss_", "a".repeat(32)) },
    { kind: "notion-token", value: parts("secret_", "a".repeat(43)) },
    { kind: "notion-token", value: parts("ntn_", "a".repeat(40)) },
    { kind: "airtable-token", value: parts("pat", "a".repeat(14), ".", "b".repeat(64)) },
    { kind: "sentry-token", value: parts("sntrys_", "a".repeat(60)) },
    { kind: "sonar-token", value: parts("sqp_", "a".repeat(40)) },
    { kind: "databricks-token", value: parts("dapi", "a".repeat(32)) },
    { kind: "replicate-token", value: parts("r8_", "a".repeat(37)) },
    { kind: "mailchimp-key", value: parts("a".repeat(32), "-us12") },
    { kind: "brevo-key", value: parts("xkeysib-", "a".repeat(64), "-", "b".repeat(16)) },
    { kind: "planetscale-token", value: parts("pscale_tkn_", "a".repeat(32)) },
    { kind: "dockerhub-token", value: parts("dckr_pat_", "a".repeat(20)) },
    { kind: "rubygems-token", value: parts("rubygems_", "a".repeat(40)) },
    { kind: "pypi-token", value: parts("pypi-AgEIcHlwaS5vcmc", "a".repeat(20)) },
    { kind: "twilio-api-key", value: parts("SK", "a".repeat(32)) },
    {
      kind: "plaid-token",
      value: parts("access-sandbox-", "12345678-1234-1234-1234-123456789012"),
    },
    {
      kind: "firebase-cloud-messaging",
      value: parts("AAAA", "a".repeat(50), ":APA91b", "b".repeat(50)),
    },
    { kind: "square-token", value: parts("sq0atp-", "a".repeat(22)) },
    { kind: "linear-token", value: parts("lin_api_", "a".repeat(40)) },
    { kind: "supabase-token", value: parts("sbp_", "a".repeat(40)) },
    { kind: "pulumi-token", value: parts("pul-", "a".repeat(40)) },
    { kind: "newrelic-key", value: parts("NRAK-", "A".repeat(27)) },
    { kind: "postman-key", value: parts("PMAK-", "a".repeat(24), "-", "b".repeat(34)) },
    {
      kind: "slack-app-token",
      value: parts("xapp-", "1-", "A1234567890", "-", "1234567890123", "-", "a".repeat(24)),
    },
    { kind: "vault-token", value: parts("hvs.", "a".repeat(24)) },
    { kind: "vault-token", value: parts("hvb.", "a".repeat(91)) },
    { kind: "mapbox-secret-token", value: parts("sk.", "a".repeat(20), ".", "b".repeat(20)) },
    { kind: "private-key", value: parts("-----BEGIN ", "PGP PRIVATE KEY BLOCK", "-----") },
    { kind: "private-key", value: parts("-----BEGIN ", "SSH2 ENCRYPTED PRIVATE KEY", "-----") },
    { kind: "grafana-token", value: parts("glsa_", "a".repeat(32), "_", "b".repeat(8)) },
    { kind: "doppler-token", value: parts("dp.pt.", "a".repeat(43)) },
    { kind: "doppler-token", value: parts("dp.st.", "a".repeat(43)) },
    { kind: "terraform-cloud-token", value: parts("a".repeat(14), ".atlasv1.", "b".repeat(60)) },
    {
      kind: "jwt",
      value: parts(
        "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9",
        ".",
        "eyJzdWIiOiIxMjM0NTY3ODkwIiwibmFtZSI6IkpvaG4gRG9lIiwiaWF0IjoxNTE2MjM5MDIyfQ",
        ".",
        "SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV_adQssw5c",
      ),
    },
  ];

  const negativeFixtures: Array<{ kind: string; value: string }> = [
    { kind: "aws-access-key", value: parts("AKIA", "1234567890ABCDE") },
    { kind: "aws-access-key", value: parts("ASIA", "1234567890ABCDE") },
    { kind: "github-token", value: parts("ghp_", "short") },
    { kind: "github-fine-grained", value: parts("github_pat_", "short") },
    { kind: "openai-key", value: parts("sk-", "abcdefghijklmnopqrstuvwxyz12345") },
    { kind: "openrouter-key", value: parts("sk-or-v1-", "a".repeat(63)) },
    { kind: "anthropic-key", value: parts("sk-", "ant-", "short") },
    { kind: "groq-key", value: parts("gsk_", "short") },
    { kind: "perplexity-key", value: parts("pplx-", "short") },
    { kind: "xai-key", value: parts("xai-", "a".repeat(59)) },
    { kind: "stripe-key", value: parts("sk_", "test_", "abcdefghijklmnopqrstuvwx") },
    { kind: "stripe-webhook", value: parts("wh", "sec_", "short") },
    { kind: "private-key", value: parts("-----BEGIN ", "PUBLIC KEY", "-----") },
    { kind: "age-secret-key", value: parts("AGE-SECRET-KEY-1", "Q".repeat(57)) },
    { kind: "slack-token", value: parts("xoxz-", "123456789012") },
    { kind: "slack-webhook", value: slackWebhook("short") },
    {
      kind: "discord-webhook",
      value: ["https:", "", "discord.com", "api", "webhooks", "123456789012345678", "short"].join("/"),
    },
    {
      kind: "discord-bot-token",
      value: parts("M", "a".repeat(23), ".", "b".repeat(6), ".", "short"),
    },
    { kind: "google-api-key", value: parts("AIza", "SyA1234567890abcdefghijklmnopqrstu") },
    { kind: "google-oauth-client-secret", value: parts("GOCSPX-", "short") },
    {
      kind: "telegram-bot-token",
      value: parts("123456789", ":", "AAEqwertyuiopasdfghjklzxcvbnm_1234"),
    },
    { kind: "npm-token", value: parts("npm_", "Nkqrstuvwxyz0123456789abcdefghijklm") },
    { kind: "gitlab-token", value: parts("glpat-", "short") },
    { kind: "gitlab-runner-token", value: parts("glrt-", "short") },
    { kind: "huggingface-token", value: parts("hf_", "short") },
    { kind: "digitalocean-token", value: parts("dop_v1_", "A".repeat(64)) },
    { kind: "sendgrid-key", value: parts("SG.", "a".repeat(21), ".", "b".repeat(43)) },
    { kind: "shopify-token", value: parts("shpat_", "a".repeat(31)) },
    { kind: "notion-token", value: parts("secret_", "short") },
    { kind: "notion-token", value: parts("ntn_", "short") },
    { kind: "airtable-token", value: parts("pat", "a".repeat(14), ".", "z".repeat(64)) },
    { kind: "sentry-token", value: parts("sntrys_", "short") },
    { kind: "sonar-token", value: parts("sqp_", "a".repeat(39)) },
    { kind: "databricks-token", value: parts("dapi", "z".repeat(32)) },
    { kind: "replicate-token", value: parts("r8_", "a".repeat(36)) },
    { kind: "mailchimp-key", value: parts("a".repeat(32), "-us") },
    { kind: "brevo-key", value: parts("xkeysib-", "a".repeat(64), "-", "short") },
    { kind: "planetscale-token", value: parts("pscale_tkn_", "short") },
    { kind: "dockerhub-token", value: parts("dckr_pat_", "short") },
    { kind: "rubygems-token", value: parts("rubygems_", "short") },
    { kind: "pypi-token", value: parts("pypi-AgEIcHlwaS5vcmc", "short") },
    { kind: "twilio-api-key", value: parts("SK", "a".repeat(31)) },
    { kind: "plaid-token", value: parts("access-sandbox-", "not-a-uuid") },
    { kind: "firebase-cloud-messaging", value: parts("AAAA", "a".repeat(50), ":APA91b", "short") },
    { kind: "square-token", value: parts("sq0atp-", "a".repeat(21)) },
    { kind: "linear-token", value: parts("lin_api_", "a".repeat(39)) },
    { kind: "supabase-token", value: parts("sbp_", "A".repeat(40)) },
    { kind: "pulumi-token", value: parts("pul-", "A".repeat(40)) },
    { kind: "newrelic-key", value: parts("NRAK-", "a".repeat(27)) },
    { kind: "postman-key", value: parts("PMAK-", "a".repeat(24), "-", "b".repeat(33)) },
    { kind: "slack-app-token", value: parts("xapp-", "1-", "A1234567890-1234567890123-", "short") },
    { kind: "vault-token", value: parts("hvs.", "a".repeat(23)) },
    { kind: "mapbox-secret-token", value: parts("pk.", "a".repeat(20), ".", "b".repeat(20)) },
    { kind: "private-key", value: parts("-----BEGIN ", "PGP PUBLIC KEY BLOCK", "-----") },
    { kind: "grafana-token", value: parts("glsa_", "a".repeat(31), "_", "b".repeat(8)) },
    { kind: "doppler-token", value: parts("dp.xx.", "a".repeat(43)) },
    { kind: "terraform-cloud-token", value: parts("a".repeat(13), ".atlasv1.", "b".repeat(60)) },
    {
      kind: "jwt",
      value: parts("eyJhbGciOiJIUzI1NiJ9", ".", "eyJzdWIiOiIxMjM0NTY3ODkwIn0"),
    },
    { kind: "jwt", value: parts("eyJhbGciOiJIUzI1NiJ9") },
    { kind: "jwt", value: parts("eyJhbGci", ".", "eyJzdWIi", ".", "c2lnbmF0dXJl") },
  ];

  it.each(positiveFixtures)("detects $kind", ({ kind, value }) => {
    const leaks = scanText("fixture.env", `VALUE=${value}\n`);
    expect(leaks.some((leak) => leak.kind === kind)).toBe(true);
  });

  it.each(negativeFixtures)("does not flag $kind lookalikes", ({ value }) => {
    expect(scanText("fixture.env", `VALUE=${value}\n`)).toEqual([]);
  });

  it("skips every positive fixture in example files", () => {
    const source = positiveFixtures.map(({ value }, index) => `KEY_${index}=${value}`).join("\n");
    expect(scanText(".env.example", source)).toEqual([]);
  });
});

describe("cli", () => {
  it("prints help without touching the filesystem", () => {
    const log = console.log;
    const lines: string[] = [];
    console.log = (message?: unknown) => lines.push(String(message ?? ""));
    try {
      expect(run(["--help"])).toBe(0);
    } finally {
      console.log = log;
    }
    expect(lines.join("\n")).toContain("Usage:");
  });

  it("check / types / example / scan round-trip", () => {
    const dir = mkdtempSync(join(tmpdir(), "envsentinel-"));
    writeFileSync(join(dir, "env.schema.json"), JSON.stringify(schema, null, 2));
    writeFileSync(
      join(dir, ".env"),
      "PORT=4000\nDATABASE_URL=https://db.local\nNODE_ENV=development\nDEBUG=false\n",
    );
    expect(run(["example", "-o", ".env.example"], dir)).toBe(0);
    expect(run(["types", "-o", "env.d.ts"], dir)).toBe(0);
    expect(run(["check"], dir)).toBe(0);
    expect(run(["diff"], dir)).toBe(0);
    expect(readFileSync(join(dir, "env.d.ts"), "utf8")).toContain("export interface Env");
    writeFileSync(join(dir, "leak.env"), `TOKEN=${FAKE_OPENAI_KEY}\n`);
    expect(run(["scan"], dir)).toBe(1);
  });

  it("checks an env file that starts with a UTF-8 BOM", () => {
    const dir = mkdtempSync(join(tmpdir(), "envsentinel-bom-"));
    writeFileSync(
      join(dir, "env.schema.json"),
      JSON.stringify({ fields: { FIRST: { type: "string" }, SECOND: { type: "number" } } }),
    );
    writeFileSync(join(dir, ".env"), "\uFEFFFIRST=ok\nSECOND=2\n");
    const logs: string[] = [];
    const origLog = console.log;
    console.log = (msg?: unknown) => logs.push(String(msg ?? ""));
    try {
      expect(run(["check", "--strict-file"], dir)).toBe(0);
    } finally {
      console.log = origLog;
    }
    expect(logs.join("\n")).toContain("ok  2 variables");
  });

  it("rejects a broken schema and --strict unknown keys", () => {
    const dir = mkdtempSync(join(tmpdir(), "envsentinel-bad-"));
    writeFileSync(join(dir, "env.schema.json"), "{not json");
    expect(run(["check"], dir)).toBe(1);
    writeFileSync(join(dir, "env.schema.json"), JSON.stringify({ fields: { PORT: { type: "number", default: "1" } } }));
    writeFileSync(join(dir, ".env"), "PORT=1\nUNKNOWN=1\n");
    expect(run(["check", "--strict"], dir)).toBe(1);
  });

  it("check --json prints a machine-readable report without values", () => {
    const dir = mkdtempSync(join(tmpdir(), "envsentinel-json-"));
    writeFileSync(
      join(dir, "env.schema.json"),
      JSON.stringify({ fields: { DATABASE_URL: { type: "url", required: true } } }),
    );
    writeFileSync(join(dir, ".env"), "");

    const logs: string[] = [];
    const origLog = console.log;
    const origErr = console.error;
    console.log = (msg?: unknown) => {
      logs.push(String(msg ?? ""));
    };
    console.error = () => {};
    const code = run(["check", "--json"], dir);
    console.log = origLog;
    console.error = origErr;
    expect(code).toBe(1);
    const report = JSON.parse(logs.join("\n"));
    expect(report.ok).toBe(false);
    expect(report.variables).toBe(0);
    expect(report.issues.some((i: { key: string }) => i.key === "DATABASE_URL")).toBe(true);
    expect(JSON.stringify(report)).not.toContain("postgres://");
  });

  it("scan --json counts files and lists leaks", () => {
    const dir = mkdtempSync(join(tmpdir(), "envsentinel-scan-json-"));
    writeFileSync(
      join(dir, ".env"),
      "PORT=1\n",
    );
    writeFileSync(
      join(dir, "leak.env"),
      `TOKEN=${FAKE_OPENAI_KEY}\n`,
    );

    const logs: string[] = [];
    const origLog = console.log;
    const origErr = console.error;
    console.log = (msg?: unknown) => {
      logs.push(String(msg ?? ""));
    };
    console.error = () => {};
    const code = run(["scan", "--json"], dir);
    console.log = origLog;
    console.error = origErr;
    expect(code).toBe(1);
    const report = JSON.parse(logs.join("\n"));
    expect(report.ok).toBe(false);
    expect(report.filesScanned).toBeGreaterThanOrEqual(2);
    expect(report.leaks.some((l: { file: string }) => l.file === "leak.env")).toBe(true);
    expect(JSON.stringify(report)).not.toContain("sk-abcdefghijklmnopqrstuvwxyz");
  });
});

describe("invokedDirectly", () => {
  it("recognizes an npm bin symlink as the CLI entrypoint", () => {
    const dir = mkdtempSync(join(tmpdir(), "envsentinel-bin-"));
    const target = join(dir, "cli.js");
    const link = join(dir, "envsentinel");
    writeFileSync(target, "#!/usr/bin/env node\n");
    symlinkSync(target, link);
    const original = process.argv[1];
    process.argv[1] = link;
    try {
      expect(invokedDirectly(pathToFileURL(target).href)).toBe(true);
    } finally {
      process.argv[1] = original;
    }
  });
});

describe("constraint fields", () => {
  it("enforces numeric bounds on number fields", () => {
    const parsed = parseSchema({ fields: { PORT: { type: "number", min: 1, max: 65535 } } });
    expect(validateEnv({ PORT: "8080" }, parsed).ok).toBe(true);
    const low = validateEnv({ PORT: "0" }, parsed);
    expect(low.ok).toBe(false);
    expect(low.issues[0].message).toBe("less than 1");
    expect(validateEnv({ PORT: "70000" }, parsed).issues[0].message).toBe("greater than 65535");
  });

  it("enforces integer on number fields", () => {
    const parsed = parseSchema({ fields: { N: { type: "number", integer: true, min: 1, max: 10 } } });
    expect(validateEnv({ N: "3" }, parsed).ok).toBe(true);
    expect(validateEnv({ N: "3.5" }, parsed).issues[0].message).toBe("not an integer");
    expect(() =>
      parseSchema({ fields: { N: { type: "number", integer: true, default: "1.5" } } }),
    ).toThrow(/invalid default \(not an integer\)/);
  });

  it("enforces length bounds on the raw value", () => {
    const parsed = parseSchema({ fields: { NAME: { type: "string", minLength: 3, maxLength: 5 } } });
    expect(validateEnv({ NAME: "abc" }, parsed).ok).toBe(true);
    expect(validateEnv({ NAME: "ab" }, parsed).issues[0].message).toBe("shorter than 3 characters");
    expect(validateEnv({ NAME: "abcdef" }, parsed).issues[0].message).toBe("longer than 5 characters");
  });

  it("counts length bounds in characters, not UTF-16 code units", () => {
    const parsed = parseSchema({ fields: { NAME: { type: "string", minLength: 2, maxLength: 3 } } });
    // "😀" is one character (two code units): it must fail a two-character
    // minimum instead of passing it, and pass a one-character maximum.
    expect(validateEnv({ NAME: "😀" }, parsed).issues[0].message).toBe("shorter than 2 characters");
    expect(validateEnv({ NAME: "😀a" }, parsed).ok).toBe(true);
    expect(validateEnv({ NAME: "😀😀😀😀" }, parsed).issues[0].message).toBe("longer than 3 characters");
    const one = parseSchema({ fields: { NAME: { type: "string", maxLength: 1 } } });
    expect(validateEnv({ NAME: "😀" }, one).ok).toBe(true);
  });

  it("checks a default against the bounds", () => {
    expect(() =>
      parseSchema({ fields: { PORT: { type: "number", min: 10, default: "5" } } }),
    ).toThrow(/invalid default \(less than 10\)/);
    expect(() =>
      parseSchema({ fields: { NAME: { type: "string", maxLength: 2, default: "abc" } } }),
    ).toThrow(/invalid default \(longer than 2 characters\)/);
  });

  it("rejects malformed or misplaced bounds", () => {
    expect(() => parseSchema({ fields: { X: { type: "number", min: "1" } } })).toThrow(/"min" must be a finite number/);
    expect(() => parseSchema({ fields: { X: { type: "number", max: Number.POSITIVE_INFINITY } } })).toThrow(/"max" must be a finite number/);
    expect(() => parseSchema({ fields: { X: { type: "string", min: 1 } } })).toThrow(/"min" is only allowed for number fields/);
    expect(() => parseSchema({ fields: { X: { type: "string", integer: true } } })).toThrow(/"integer" is only allowed for number fields/);
    expect(() => parseSchema({ fields: { X: { type: "number", integer: "yes" } } })).toThrow(/"integer" must be a boolean/);
    expect(() => parseSchema({ fields: { X: { type: "number", minLength: 1 } } })).toThrow(/"minLength" is only allowed for textual fields/);
    expect(() => parseSchema({ fields: { X: { type: "boolean", maxLength: 1 } } })).toThrow(/"maxLength" is only allowed for textual fields/);
    expect(() => parseSchema({ fields: { X: { type: "number", min: 5, max: 1 } } })).toThrow(/"min" must not be greater than "max"/);
    expect(() => parseSchema({ fields: { X: { type: "string", minLength: 5, maxLength: 1 } } })).toThrow(/"minLength" must not be greater than "maxLength"/);
    expect(() => parseSchema({ fields: { X: { type: "string", minLength: 1.5 } } })).toThrow(/"minLength" must be a non-negative integer/);
    expect(() => parseSchema({ fields: { X: { type: "string", maxLength: -1 } } })).toThrow(/"maxLength" must be a non-negative integer/);
    expect(() => parseSchema({ fields: { X: { type: "string", maxLength: 0 } } })).toThrow(/"maxLength": 0 allows only an empty value/);
  });

  it("allows maxLength 0 when the field is optional", () => {
    const parsed = parseSchema({ fields: { NOTE: { type: "string", required: false, maxLength: 0 } } });
    expect(validateEnv({}, parsed).ok).toBe(true);
  });

  it("generates an example that satisfies the bounds", () => {
    const cases: Array<Record<string, Record<string, unknown>>> = [
      { PORT: { type: "number", min: 1024, max: 2048 } },
      { NEG: { type: "number", max: -10 } },
      { NAME: { type: "string", minLength: 20 } },
      { SHORT: { type: "string", maxLength: 4 } },
      { URL: { type: "url", minLength: 40 } },
      { EMAIL: { type: "email", minLength: 30 } },
      { BLOB: { type: "json", minLength: 8 } },
      { MODE: { type: "enum", values: ["a", "production"], minLength: 5 } },
      { EMOJI: { type: "enum", values: ["😀😀😀😀"], maxLength: 4 } },
    ];
    for (const fields of cases) {
      const parsed = parseSchema({ fields });
      const example = parseEnv(exampleFromSchema(parsed));
      const report = validateEnv(example, parsed);
      expect(report.issues.filter((issue) => issue.severity === "error")).toEqual([]);
    }
  });

  it("generates an example that satisfies patterns and type constraints", () => {
    const cases: Array<Record<string, Record<string, unknown>>> = [
      { CODE: { type: "string", pattern: "^[A-Z]{3}$" } },
      { PIN: { type: "number", pattern: "^\\d{4}$", min: 1000 } },
      { SLUG: { type: "string", pattern: "^[a-z]+$", minLength: 10 } },
      { SHORT: { type: "string", pattern: "^x+$", maxLength: 3 } },
      { URL: { type: "url", pattern: "^https://example\\.com/.*$", minLength: 40 } },
      { EMAIL: { type: "email", minLength: 100 } },
      { MODE: { type: "enum", values: ["ab", "production"], pattern: "^prod" } },
      { FLAG: { type: "boolean", pattern: "^(true|false)$" } },
      { BLOB: { type: "json", pattern: "^\\{.*\\}$", minLength: 8 } },
      { SECRET: { type: "string", secret: true, pattern: "^[0-9a-f]{32}$" } },
      { HASH: { type: "string", pattern: "^[a-f0-9]{70,}$" } },
      { LONG: { type: "string", pattern: "^[a-z]+$", minLength: 200 } },
      { REDIS_URL: { type: "url", pattern: "^rediss://" } },
      { CORP_EMAIL: { type: "email", pattern: "^[a-z]+@corp\\." } },
      { HEX_JSON: { type: "json", pattern: "^[a-f0-9]{8}$" } },
      // The sampler matches the whole structure, but these patterns are
      // unanchored on one side: padding still satisfies the real regex.
      { URL_PREFIX: { type: "string", pattern: "^https?://", minLength: 9 } },
      { SUFFIX: { type: "string", pattern: "abc$", minLength: 5 } },
      { EMOJI: { type: "string", pattern: "^😀+$", minLength: 1 } },
    ];
    for (const fields of cases) {
      const parsed = parseSchema({ fields });
      const example = parseEnv(exampleFromSchema(parsed));
      const report = validateEnv(example, parsed);
      expect(report.issues.filter((issue) => issue.severity === "error")).toEqual([]);
    }
  });

  it("reports a required field whose constraints no placeholder can satisfy", () => {
    const cases: Array<Record<string, Record<string, unknown>>> = [
      { URL: { type: "url", maxLength: 5 } },
      { EMAIL: { type: "email", maxLength: 4 } },
      { MODE: { type: "enum", values: ["a"], pattern: "^b" } },
      { CODE: { type: "string", pattern: "^a$", minLength: 2 } },
      // In code-unit regexp terms ^😀+$ is one high surrogate followed by low
      // ones: every 3-character match is unpaired and cannot be written as
      // UTF-8, so no usable placeholder exists.
      { EMOJI: { type: "string", pattern: "^😀+$", minLength: 3 } },
      { PORT: { type: "number", pattern: "^[a-z]+$" } },
      { FLAG: { type: "boolean", pattern: "^[A-Z]{3}$" } },
    ];
    for (const fields of cases) {
      const parsed = parseSchema({ fields });
      expect(() => exampleFromSchema(parsed)).toThrow(/cannot generate an example value for field/);
    }
  });

  it("refuses to allocate a gigantic placeholder", () => {
    const parsed = parseSchema({ fields: { BIG: { type: "string", minLength: 1_000_000 } } });
    expect(() => exampleFromSchema(parsed)).toThrow(/cannot generate an example value for field BIG/);
    const optional = parseSchema({
      fields: { BIG: { type: "string", minLength: 1_000_000, required: false } },
    });
    expect(parseEnv(exampleFromSchema(optional)).BIG).toBe("");
  });

  it("falls back to an empty value for an optional field with impossible constraints", () => {
    const parsed = parseSchema({
      fields: { URL: { type: "url", maxLength: 5, required: false } },
    });
    const example = parseEnv(exampleFromSchema(parsed));
    expect(example.URL).toBe("");
    expect(validateEnv(example, parsed).ok).toBe(true);
  });
});

describe("parseSchema", () => {
  it("rejects missing fields and unknown types", () => {
    expect(() => parseSchema({})).toThrow(/fields/);
    expect(() => parseSchema({ fields: { X: { type: "nope" } } })).toThrow(/unknown type/);
  });
});

describe("pattern fields", () => {
  it("validates the raw value against the pattern before coercion", () => {
    const parsed = parseSchema({
      fields: {
        SLUG: { type: "string", pattern: "^[a-z0-9-]+$" },
        PORT: { type: "number", pattern: "^\\d+$" },
      },
    });
    expect(validateEnv({ SLUG: "api-v2", PORT: "3000" }, parsed).ok).toBe(true);
    const bad = validateEnv({ SLUG: "API v2", PORT: "30.5" }, parsed);
    expect(bad.ok).toBe(false);
    expect(bad.issues.map((issue) => issue.message)).toEqual([
      "does not match pattern ^[a-z0-9-]+$",
      "does not match pattern ^\\d+$",
    ]);
  });

  it("rejects an invalid regex, a non-string pattern, and a mismatching default", () => {
    expect(() => parseSchema({ fields: { X: { type: "string", pattern: "(" } } })).toThrow(/invalid "pattern"/);
    expect(() => parseSchema({ fields: { X: { type: "string", pattern: 5 } } })).toThrow(/"pattern" must be a string/);
    expect(() =>
      parseSchema({ fields: { X: { type: "string", pattern: "^a+$", default: "b" } } }),
    ).toThrow(/invalid default/);
  });
});
