import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { InMemoryTransport, LATEST_PROTOCOL_VERSION, Server } from "@modelcontextprotocol/server";
import { describe, expect, it } from "vitest";
import { createMcpServer } from "../src/mcp.js";
import { FAKE_OPENAI_KEY } from "./fixtures.js";

const TOOL_NAMES = ["diff_env", "doctor", "generate_example", "generate_types", "init_schema", "scan_secrets", "validate_env"];

function fixture(): string {
  const root = mkdtempSync(join(tmpdir(), "envsentinel-protocol-"));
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
  writeFileSync(join(root, ".env"), "PORT=4000\nDATABASE_URL=https://db.local\n");
  writeFileSync(join(root, ".env.example"), "PORT=0\nDATABASE_URL=postgres://user:pass@localhost:5432/app\n");
  writeFileSync(join(root, "leak.env"), `TOKEN=${FAKE_OPENAI_KEY}\n`);
  return root;
}

async function connect(): Promise<{
  client: Server;
  request: (name: string, args: Record<string, unknown>) => Promise<any>;
  close: () => Promise<void>;
}> {
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const server = createMcpServer();
  const client = new Server({ name: "test-client", version: "1.0.0" }, { capabilities: {} });
  await server.connect(serverTransport);
  await client.connect(clientTransport);
  await client.request({
    method: "initialize",
    params: {
      protocolVersion: LATEST_PROTOCOL_VERSION,
      capabilities: {},
      clientInfo: { name: "test-client", version: "1.0.0" },
    },
  });
  await client.notification({ method: "notifications/initialized" });
  return {
    client,
    request: async (name, args) =>
      client.request({ method: "tools/call", params: { name, arguments: args } }),
    close: async () => {
      await client.close();
      await server.close();
    },
  };
}

describe("envsentinel MCP server over stdio protocol", () => {
  it("lists every read-only tool", async () => {
    const { client, close } = await connect();
    try {
      const list = await client.request({ method: "tools/list" });
      expect(list.tools.map((tool) => tool.name).sort()).toEqual(TOOL_NAMES);
      for (const tool of list.tools) {
        expect(tool.annotations?.readOnlyHint).toBe(true);
        expect(tool.outputSchema).toBeDefined();
      }
    } finally {
      await close();
    }
  });

  it("calls validate_env without returning values", async () => {
    const root = fixture();
    const { request, close } = await connect();
    try {
      const result = await request("validate_env", { root });
      expect(result.isError).toBeFalsy();
      expect(result.structuredContent.ok).toBe(true);
      expect(result.structuredContent.variables).toBe(2);
      expect(result.structuredContent.schema).toBe("env.schema.json");
      expect(JSON.stringify(result)).not.toContain("https://db.local");
      expect(JSON.stringify(result)).not.toContain("4000");
    } finally {
      await close();
    }
  });

  it("returns a tool error for a missing schema", async () => {
    const root = mkdtempSync(join(tmpdir(), "envsentinel-protocol-empty-"));
    const { request, close } = await connect();
    try {
      const result = await request("validate_env", { root });
      expect(result.isError).toBe(true);
      expect(result.content[0].text).toContain("schema not found");
    } finally {
      await close();
    }
  });

  it("calls scan_secrets for text and a directory, and rejects text+root", async () => {
    const root = fixture();
    const { request, close } = await connect();
    try {
      const text = await request("scan_secrets", {
        text: `TOKEN=${FAKE_OPENAI_KEY}\n`,
      });
      expect(text.structuredContent.leaks[0].file).toBe("<text>");
      expect(JSON.stringify(text)).not.toContain("sk-abcdefghijklmnopqrstuvwxyz");

      const tree = await request("scan_secrets", { root, limit: 1 });
      expect(tree.structuredContent.root).toBe(root);
      expect(tree.structuredContent.count).toBeGreaterThanOrEqual(1);
      expect(tree.structuredContent.leaks).toHaveLength(1);

      const both = await request("scan_secrets", { root, text: "x" });
      expect(both.isError).toBe(true);
      expect(both.content[0].text).toContain("either text or root");
    } finally {
      await close();
    }
  });

  it("calls generate_example, generate_types, diff_env, and doctor", async () => {
    const root = fixture();
    const { request, close } = await connect();
    try {
      const example = await request("generate_example", { root });
      expect(example.structuredContent.schema).toBe("env.schema.json");
      expect(example.structuredContent.content).toContain("DATABASE_URL=");

      const types = await request("generate_types", { root });
      expect(types.structuredContent.content).toContain("export interface Env");
      expect(types.structuredContent.content).toContain("PORT: number");

      const diff = await request("diff_env", { root });
      expect(diff.structuredContent.ok).toBe(true);
      expect(diff.structuredContent.missing).toEqual([]);

      const doctor = await request("doctor", { root });
      expect(doctor.isError).toBeFalsy();
      expect(doctor.structuredContent.checks.map((check: { id: string }) => check.id)).toContain("schema");
      expect(JSON.stringify(doctor)).not.toContain("https://db.local");
    } finally {
      await close();
    }
  });

  it("returns tool errors for scan, example, and diff failures", async () => {
    const root = mkdtempSync(join(tmpdir(), "envsentinel-protocol-errors-"));
    const { request, close } = await connect();
    try {
      const scan = await request("scan_secrets", { root: join(root, "missing") });
      expect(scan.isError).toBe(true);
      expect(scan.content[0].text).toContain("scan root not found");

      const example = await request("generate_example", { root });
      expect(example.isError).toBe(true);
      expect(example.content[0].text).toContain("schema not found");

      const diff = await request("diff_env", { root });
      expect(diff.isError).toBe(true);
      expect(diff.content[0].text).toContain("missing .env.example");
    } finally {
      await close();
    }
  });

  it("returns a tool error for a broken schema", async () => {
    const root = mkdtempSync(join(tmpdir(), "envsentinel-protocol-broken-"));
    writeFileSync(join(root, "env.schema.json"), "{not json");
    const { request, close } = await connect();
    try {
      const result = await request("generate_types", { root });
      expect(result.isError).toBe(true);
      expect(result.content[0].text).toContain("invalid JSON");
    } finally {
      await close();
    }
  });
});
