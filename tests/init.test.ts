import { existsSync, linkSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { defaultSchemaName, inferField, schemaFromEnv } from "../src/init.js";
import { run } from "../src/cli.js";

function temp(): string {
  return mkdtempSync(join(tmpdir(), "envsentinel-init-"));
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

describe("schemaFromEnv", () => {
  it("infers a type for every value", () => {
    const schema = schemaFromEnv(`
STRING=hello
PORT=3000
RATIO=0.5
NEG=-2
DEBUG=true
SWITCH=off
DATABASE_URL=postgres://user:pass@localhost:5432/app
SITE=https://example.com
EMAIL=dev@example.com
CONFIG={"a":1}
LIST=[1,2]
EMPTY=
HEX=0x10
`);
    expect(schema.fields.STRING).toMatchObject({ type: "string", required: true });
    expect(schema.fields.PORT).toMatchObject({ type: "number", required: true });
    expect(schema.fields.RATIO.type).toBe("number");
    expect(schema.fields.NEG.type).toBe("number");
    expect(schema.fields.DEBUG.type).toBe("boolean");
    expect(schema.fields.SWITCH.type).toBe("boolean");
    expect(schema.fields.DATABASE_URL.type).toBe("url");
    expect(schema.fields.SITE.type).toBe("url");
    expect(schema.fields.EMAIL.type).toBe("email");
    expect(schema.fields.CONFIG.type).toBe("json");
    expect(schema.fields.LIST.type).toBe("json");
    expect(schema.fields.EMPTY).toMatchObject({ type: "string", required: false });
    expect(schema.fields.HEX.type).toBe("string");
  });

  it("keeps the first key of a file that starts with a UTF-8 BOM", () => {
    const schema = schemaFromEnv("\uFEFFFIRST=1\nSECOND=two\n");
    expect(Object.keys(schema.fields)).toEqual(["FIRST", "SECOND"]);
    expect(schema.fields.FIRST.type).toBe("number");
  });

  it("marks secret-looking keys for every inferred type and never copies a value", () => {
    const schema = schemaFromEnv(
      "API_TOKEN=super-secret-value\nAPI_KEY=123\nSECRET_URL=https://example.com\nDATABASE_URL=postgres://u:p@h/db\nPUBLIC_NAME=ok\nEMPTY_SECRET=\nAUTHORIZATION=abc\n",
    );
    expect(schema.fields.API_TOKEN.secret).toBe(true);
    expect(schema.fields.API_KEY).toMatchObject({ type: "number", secret: true });
    expect(schema.fields.SECRET_URL).toMatchObject({ type: "url", secret: true });
    expect(schema.fields.DATABASE_URL.secret).toBeUndefined();
    expect(schema.fields.PUBLIC_NAME.secret).toBeUndefined();
    expect(schema.fields.EMPTY_SECRET).toMatchObject({ secret: true, required: false });
    expect(schema.fields.AUTHORIZATION.secret).toBe(true);
    const text = JSON.stringify(schema);
    expect(text).not.toContain("super-secret-value");
    expect(text).not.toContain("postgres://u:p@h/db");
    expect(text).not.toContain("ok");
  });

  it("uses the comment block directly above a key as its description", () => {
    const schema = schemaFromEnv("# HTTP port\n# for the api\nPORT=3000\n\n# detached\n\nA=1\n");
    expect(schema.fields.PORT.description).toBe("HTTP port for the api");
    expect(schema.fields.A.description).toBeUndefined();
  });

  it("never copies a secret or an assignment from a comment into the schema", () => {
    const secret = ["sk-", "abcdefghijklmnopqrstuvwxyz123456"].join("");
    const schema = schemaFromEnv(
      `# HTTP port\n# OLD_API_KEY=${secret}\nPORT=3000\n` +
        "# LEGACY_TOKEN=plain-value\nTOKEN=abc\n" +
        `# the token was ${secret} once\nAPI_KEY=x\n` +
        "# just prose\nNAME=y\n",
    );
    for (const key of ["PORT", "TOKEN", "API_KEY"] as const) {
      expect(schema.fields[key].description).toBeUndefined();
    }
    expect(schema.fields.NAME.description).toBe("just prose");
    expect(JSON.stringify(schema)).not.toContain(secret);
    expect(JSON.stringify(schema)).not.toContain("plain-value");
  });

  it("drops credential-style colon lines from comments", () => {
    const schema = schemaFromEnv(
      "# password: hunter2\nA=1\n" +
        "# API key: abc123\nB=1\n" +
        "# token: xyz\nC=1\n" +
        "# Authorization: Bearer abc123def456\nF=1\n" +
        "# Proxy-Authorization: Basic dXNlcjpwYXNz\nG=1\n" +
        "# {password: hunter2}\nH=1\n" +
        "# (token: hunter2)\nI=1\n" +
        '# {"api_key": "hunter2"}\nJ=1\n' +
        "# HTTP port: 3000\nD=1\n" +
        "# just prose\nE=1\n",
    );
    for (const key of ["A", "B", "C", "F", "G", "H", "I", "J"] as const) {
      expect(schema.fields[key].description).toBeUndefined();
    }
    expect(schema.fields.D.description).toBe("HTTP port: 3000");
    expect(schema.fields.E.description).toBe("just prose");
    const text = JSON.stringify(schema);
    expect(text).not.toContain("hunter2");
    expect(text).not.toContain("abc123");
    expect(text).not.toContain("xyz");
    expect(text).not.toContain("Bearer");
    expect(text).not.toContain("dXNlcjpwYXNz");
  });

  it("checks every colon line in a comment, not only the first", () => {
    const schema = schemaFromEnv(
      "# notes: see token: hunter2\nA=1\n" +
        "# see: https://x db_password: hunter2\nB=1\n" +
        "# note: password: hunter2\nD=1\n" +
        "# HTTP port: 3000\nC=1\n",
    );
    expect(schema.fields.A.description).toBeUndefined();
    expect(schema.fields.B.description).toBeUndefined();
    expect(schema.fields.D.description).toBeUndefined();
    expect(schema.fields.C.description).toBe("HTTP port: 3000");
    expect(JSON.stringify(schema)).not.toContain("hunter2");
  });

  it("treats a dotted or dashed key as an assignment too", () => {
    const schema = schemaFromEnv(
      "# db-password=hunter2\nA=1\n" +
        "# db.password=hunter2\nB=1\n" +
        "# see https://example.com/?api_key=hunter2\nC=1\n" +
        "# &token=hunter2&next=1\nD=1\n" +
        "# (secret=abc123)\nE=1\n" +
        "# HTTP port: 3000\nF=1\n" +
        "# Docs: https://example.com/guide\nG=1\n",
    );
    for (const key of ["A", "B", "C", "D", "E"] as const) {
      expect(schema.fields[key].description).toBeUndefined();
    }
    expect(schema.fields.F.description).toBe("HTTP port: 3000");
    expect(schema.fields.G.description).toBe("Docs: https://example.com/guide");
    expect(JSON.stringify(schema)).not.toContain("hunter2");
    expect(JSON.stringify(schema)).not.toContain("abc123");
  });

  it("does not let a scan marker hide a secret from the schema check", () => {
    const secret = ["sk-", "abcdefghijklmnopqrstuvwxyz123456"].join("");
    const schema = schemaFromEnv(`# rotate ${secret} envsentinel-ignore\nA=1\n`);
    expect(schema.fields.A.description).toBeUndefined();
    expect(JSON.stringify(schema)).not.toContain(secret);
  });

  it("never copies a credential embedded in a URL from a comment", () => {
    const schema = schemaFromEnv(
      "# DB: postgres://admin:hunter2@db.example.com:5432/prod\nDATABASE_URL=postgres://a@b.c/d\n" +
        "# API https://user:token@api.example.com/v1\nAPI_URL=https://api.example.com\n" +
        "# Docs: https://api.example.com/v1\nSITE_URL=https://example.com\n" +
        "# Mail dev@example.com\nEMAIL=dev@example.com\n",
    );
    expect(schema.fields.DATABASE_URL.description).toBeUndefined();
    expect(schema.fields.API_URL.description).toBeUndefined();
    expect(schema.fields.SITE_URL.description).toBe("Docs: https://api.example.com/v1");
    expect(schema.fields.EMAIL.description).toBe("Mail dev@example.com");
    const text = JSON.stringify(schema);
    expect(text).not.toContain("hunter2");
    expect(text).not.toContain("token@");
  });

  it("never copies a JWT from a comment", () => {
    const jwt = [
      "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9",
      "eyJzdWIiOiIxMjM0NTY3ODkwIn0",
      "dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U",
    ].join(".");
    const schema = schemaFromEnv(
      `# Bearer ${jwt}\nA=1\n# ${jwt}\nB=1\n# just prose\nC=1\n`,
    );
    expect(schema.fields.A.description).toBeUndefined();
    expect(schema.fields.B.description).toBeUndefined();
    expect(schema.fields.C.description).toBe("just prose");
    expect(JSON.stringify(schema)).not.toContain("eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9");
  });

  it("keeps the last assignment for a duplicate key", () => {
    const schema = schemaFromEnv("A=1\nA=hello\n");
    expect(schema.fields.A.type).toBe("string");
  });

  it("parses multi-line quoted values", () => {
    const begin = ["-----BEGIN", "RSA PRIVATE KEY-----"].join(" ");
    const pem = `${begin}\nMIIEpAIBAAKCAQEA\n-----END RSA PRIVATE KEY-----`;
    const schema = schemaFromEnv(`PRIVATE_KEY="${pem}"\nAFTER=1\n`);
    expect(schema.fields.PRIVATE_KEY).toMatchObject({ type: "string", secret: true });
    expect(schema.fields.AFTER.type).toBe("number");
  });

  it("emits an empty fields map for an empty file and keeps a given name", () => {
    expect(schemaFromEnv("", "demo")).toEqual({ name: "demo", fields: {} });
  });

  it("treats 1 and 0 as numbers, not booleans", () => {
    expect(inferField("FLAG", "1").type).toBe("number");
    expect(inferField("FLAG", "0").type).toBe("number");
  });
});

describe("defaultSchemaName", () => {
  it("reads package.json and tolerates it being absent or broken", () => {
    const dir = temp();
    expect(defaultSchemaName(dir)).toBeUndefined();
    writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "demo-api" }));
    expect(defaultSchemaName(dir)).toBe("demo-api");
    writeFileSync(join(dir, "package.json"), `\uFEFF${JSON.stringify({ name: "bom-api" })}`);
    expect(defaultSchemaName(dir)).toBe("bom-api");
    writeFileSync(join(dir, "package.json"), "{broken");
    expect(defaultSchemaName(dir)).toBeUndefined();
  });
});

describe("cli init", () => {
  it("writes env.schema.json and the result passes check", () => {
    const dir = temp();
    writeFileSync(
      join(dir, ".env"),
      "# HTTP port\nPORT=3000\nDEBUG=true\nDATABASE_URL=postgres://user:pass@localhost:5432/app\nTOKEN=abc\n",
    );

    const result = capture(() => run(["init"], dir));
    expect(result.code).toBe(0);
    expect(result.out.join("\n")).toContain("wrote env.schema.json");

    const schema = JSON.parse(readFileSync(join(dir, "env.schema.json"), "utf8"));
    expect(schema.fields.PORT).toMatchObject({ type: "number", description: "HTTP port" });
    expect(schema.fields.TOKEN.secret).toBe(true);
    expect(JSON.stringify(schema)).not.toContain("postgres://user:pass");

    const check = capture(() => run(["check", "--strict-file"], dir));
    expect(check.code).toBe(0);
    expect(check.out.join("\n")).toContain("ok  4 variables");
  });

  it("refuses to overwrite without --force", () => {
    const dir = temp();
    writeFileSync(join(dir, ".env"), "A=1\n");
    writeFileSync(join(dir, "env.schema.json"), "old");

    const refused = capture(() => run(["init"], dir));
    expect(refused.code).toBe(1);
    expect(refused.err.join("\n")).toContain("env.schema.json already exists (use --force to overwrite)");
    expect(readFileSync(join(dir, "env.schema.json"), "utf8")).toBe("old");

    expect(capture(() => run(["init", "--force"], dir)).code).toBe(0);
    expect(JSON.parse(readFileSync(join(dir, "env.schema.json"), "utf8")).fields.A.type).toBe("number");
  });

  it("supports --env, -o, and stdout", () => {
    const dir = temp();
    writeFileSync(join(dir, "custom.env"), "A=1\n");

    expect(capture(() => run(["init", "--env", "custom.env", "-o", "custom.schema.json"], dir)).code).toBe(0);
    expect(existsSync(join(dir, "custom.schema.json"))).toBe(true);

    const printed = capture(() => run(["init", "--env=custom.env", "-o=-"], dir));
    expect(printed.code).toBe(0);
    expect(JSON.parse(printed.out.join("\n")).fields.A.type).toBe("number");
  });

  it("uses the package name as the schema name", () => {
    const dir = temp();
    writeFileSync(join(dir, ".env"), "A=1\n");
    writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "demo-api" }));
    expect(capture(() => run(["init"], dir)).code).toBe(0);
    expect(JSON.parse(readFileSync(join(dir, "env.schema.json"), "utf8")).name).toBe("demo-api");
  });

  it("reports a missing env file", () => {
    const dir = temp();
    const result = capture(() => run(["init"], dir));
    expect(result.code).toBe(1);
    expect(result.err.join("\n")).toContain("missing .env");
  });

  it("refuses to overwrite the env file it reads, even with --force", () => {
    const dir = temp();
    const env = "SECRET=keep-me\nPORT=3000\n";
    writeFileSync(join(dir, ".env"), env);

    for (const argv of [
      ["init", "--force", "-o", ".env"],
      ["init", "--force", "--out", "./.env"],
      ["init", "--env", ".env", "-o", ".env"],
    ]) {
      const result = capture(() => run(argv, dir));
      expect(result.code).toBe(1);
      expect(result.err.join("\n")).toContain("refusing to overwrite the source env file .env");
      expect(readFileSync(join(dir, ".env"), "utf8")).toBe(env);
    }
  });

  it("refuses an output symlink that points at the env file", () => {
    const dir = temp();
    const env = "SECRET=keep-me\n";
    writeFileSync(join(dir, ".env"), env);
    symlinkSync(join(dir, ".env"), join(dir, "schema-link.json"));

    const result = capture(() => run(["init", "--force", "-o", "schema-link.json"], dir));
    expect(result.code).toBe(1);
    expect(result.err.join("\n")).toContain("refusing to overwrite the source env file .env");
    expect(readFileSync(join(dir, ".env"), "utf8")).toBe(env);
  });

  it("refuses an output hardlink that shares the env file's inode", () => {
    const dir = temp();
    const env = "SECRET=keep-me\n";
    writeFileSync(join(dir, ".env"), env);
    linkSync(join(dir, ".env"), join(dir, "schema-link.json"));

    const result = capture(() => run(["init", "--force", "-o", "schema-link.json"], dir));
    expect(result.code).toBe(1);
    expect(result.err.join("\n")).toContain("refusing to overwrite the source env file .env");
    expect(readFileSync(join(dir, ".env"), "utf8")).toBe(env);
  });

  it("refuses to write the schema over another env file", () => {
    const dir = temp();
    writeFileSync(join(dir, ".env"), "A=1\n");
    writeFileSync(join(dir, "prod.env"), "SECRET=keep-me\n");

    const result = capture(() => run(["init", "-o", "prod.env"], dir));
    expect(result.code).toBe(1);
    expect(result.err.join("\n")).toContain("refusing to overwrite the env file prod.env");
    expect(readFileSync(join(dir, "prod.env"), "utf8")).toBe("SECRET=keep-me\n");
  });

  it("prefixes write errors with the output path", () => {
    const dir = temp();
    writeFileSync(join(dir, ".env"), "A=1\n");
    const result = capture(() => run(["init", "-o", "missing/dir/env.schema.json"], dir));
    expect(result.code).toBe(1);
    expect(result.err.join("\n")).toContain("missing/dir/env.schema.json: cannot write file");
  });
});
