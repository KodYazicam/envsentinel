import { McpServer } from "@modelcontextprotocol/server";
import { serveStdio } from "@modelcontextprotocol/server/stdio";
import type { CallToolResult } from "@modelcontextprotocol/server";
import { z } from "zod";
import { packageVersion } from "./version.js";
import {
  diffEnv,
  doctorProject,
  generateExample,
  generateTypes,
  initSchema,
  scanSecrets,
  validateEnvironment,
} from "./mcp-tools.js";

const READ_ONLY = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false,
} as const;

const rootSchema = z
  .string()
  .optional()
  .describe("Project directory. Defaults to the server process's current working directory.");

const schemaPathSchema = z
  .string()
  .optional()
  .describe("Schema path relative to root. Default: env.schema.json, then envsentinel.schema.json.");

function errorResult(error: unknown): CallToolResult {
  const message = error instanceof Error ? error.message : String(error);
  return {
    isError: true,
    content: [{ type: "text", text: `envsentinel: ${message}` }],
  };
}

export function createMcpServer(): McpServer {
  const server = new McpServer({
    name: "envsentinel",
    version: packageVersion(),
  });

  server.registerTool(
    "validate_env",
    {
      title: "Validate environment file",
      description:
        "Validate a local .env file against env.schema.json. Returns issue metadata and counts, never variable values. Lines that are not a readable assignment are reported by line number and reason. " +
        "Use this after generating or editing .env, config, or deployment docs. By default, missing keys are not filled from the server process environment; set strictFile=false to match the CLI. " +
        "Set expand=true to resolve $NAME / ${NAME} references (including ${NAME:-default}) before validating, like check --expand. " +
        "Runs locally; no network access.",
      inputSchema: z.object({
        root: rootSchema,
        schema: schemaPathSchema,
        env: z.string().optional().describe("Env file path relative to root. Default: .env."),
        strict: z.boolean().optional().describe("Treat warnings (unknown keys, duplicate assignments) as errors. Default: false."),
        strictFile: z
          .boolean()
          .optional()
          .describe("Do not fill missing schema keys from process.env. Default: true in MCP."),
        expand: z
          .boolean()
          .optional()
          .describe(
            "Resolve $NAME / ${NAME} references (with ${NAME:-default}) before validating. process.env is only consulted when strictFile is false. Default: false.",
          ),
      }),
      outputSchema: z.object({
        ok: z.boolean(),
        schema: z.string(),
        env: z.string(),
        variables: z.number().int(),
        issues: z.array(
          z.object({
            key: z.string(),
            message: z.string(),
            severity: z.enum(["error", "warning"]),
            line: z.number().int().optional(),
          }),
        ),
      }),
      annotations: READ_ONLY,
    },
    async (input) => {
      try {
        const output = validateEnvironment(input);
        return {
          content: [{ type: "text", text: JSON.stringify(output, null, 2) }],
          structuredContent: output,
        };
      } catch (error) {
        return errorResult(error);
      }
    },
  );

  server.registerTool(
    "scan_secrets",
    {
      title: "Scan for leaked secrets",
      description:
        "Scan a local directory tree or a text string for leaked API keys, tokens, private keys, and webhook URLs. " +
        "Returns file:line, kind, and optional env key; never returns the secret value. Skips .env.example, lockfiles, node_modules, build output, and the paths in .envsentinelignore. " +
        "Runs locally; no network access.",
      inputSchema: z.object({
        text: z
          .string()
          .optional()
          .describe("Scan this text instead of a directory. Cannot be combined with root."),
        root: rootSchema,
        exclude: z
          .array(z.string())
          .optional()
          .describe("Files or directories to skip while scanning a tree, relative to root. Default: none."),
        limit: z
          .number()
          .int()
          .positive()
          .max(5_000)
          .optional()
          .describe("Maximum leaks to return. Default: 500."),
        entropy: z
          .boolean()
          .optional()
          .describe("Also flag high-entropy values assigned to credential-looking keys, and passwords embedded in URLs. Default: false."),
      }),
      outputSchema: z.object({
        root: z.string().nullable(),
        scannedFiles: z.number().int(),
        count: z.number().int(),
        truncated: z.boolean(),
        leaks: z.array(
          z.object({
            file: z.string(),
            line: z.number().int(),
            kind: z.string(),
            key: z.string().optional(),
          }),
        ),
      }),
      annotations: READ_ONLY,
    },
    async (input) => {
      try {
        if (input.text !== undefined && input.root !== undefined) {
          return errorResult("scan_secrets accepts either text or root, not both");
        }
        const output = scanSecrets(input);
        return {
          content: [{ type: "text", text: JSON.stringify(output, null, 2) }],
          structuredContent: output,
        };
      } catch (error) {
        return errorResult(error);
      }
    },
  );

  server.registerTool(
    "generate_example",
    {
      title: "Generate .env.example",
      description:
        "Generate an .env.example file from env.schema.json without writing to disk. " +
        "Returns the complete file content, including comments and safe placeholders. Use this when onboarding a project or documenting required environment variables.",
      inputSchema: z.object({
        root: rootSchema,
        schema: schemaPathSchema,
      }),
      outputSchema: z.object({
        schema: z.string(),
        content: z.string(),
      }),
      annotations: READ_ONLY,
    },
    async (input) => {
      try {
        const output = generateExample(input);
        return {
          content: [{ type: "text", text: output.content }],
          structuredContent: output,
        };
      } catch (error) {
        return errorResult(error);
      }
    },
  );

  server.registerTool(
    "generate_types",
    {
      title: "Generate TypeScript env types",
      description:
        "Generate TypeScript declarations (Env plus ProcessEnv fields) from env.schema.json without writing to disk. " +
        "Returns the complete env.d.ts content. Use this after changing the schema; values are not included.",
      inputSchema: z.object({
        root: rootSchema,
        schema: schemaPathSchema,
      }),
      outputSchema: z.object({
        schema: z.string(),
        content: z.string(),
      }),
      annotations: READ_ONLY,
    },
    async (input) => {
      try {
        const output = generateTypes(input);
        return {
          content: [{ type: "text", text: output.content }],
          structuredContent: output,
        };
      } catch (error) {
        return errorResult(error);
      }
    },
  );

  server.registerTool(
    "init_schema",
    {
      title: "Infer env.schema.json from .env",
      description:
        "Infer an envsentinel schema from an existing .env file and return the JSON content without writing to disk. " +
        "Types come from the values, secret-looking keys are marked, and comments above a key become descriptions. Values are never copied into the schema. " +
        "Use this to bootstrap env.schema.json before validating.",
      inputSchema: z.object({
        root: rootSchema,
        env: z.string().optional().describe("Env file path relative to root. Default: .env."),
        name: z.string().optional().describe("Schema name. Default: the package.json name, when there is one."),
      }),
      outputSchema: z.object({
        env: z.string(),
        content: z.string(),
      }),
      annotations: READ_ONLY,
    },
    async (input) => {
      try {
        const output = initSchema(input);
        return {
          content: [{ type: "text", text: output.content }],
          structuredContent: output,
        };
      } catch (error) {
        return errorResult(error);
      }
    },
  );

  server.registerTool(
    "diff_env",
    {
      title: "Diff .env against .env.example",
      description:
        "Compare a local .env file with .env.example and return missing and extra keys. " +
        "Use this before deployment to catch the classic works-on-my-machine configuration bug. Only key names are returned, never values.",
      inputSchema: z.object({
        root: rootSchema,
        example: z
          .string()
          .optional()
          .describe("Example file path relative to root. Default: .env.example."),
        env: z.string().optional().describe("Env file path relative to root. Default: .env."),
      }),
      outputSchema: z.object({
        ok: z.boolean(),
        example: z.string(),
        env: z.string(),
        missing: z.array(z.string()),
        extra: z.array(z.string()),
      }),
      annotations: READ_ONLY,
    },
    async (input) => {
      try {
        const output = diffEnv(input);
        return {
          content: [{ type: "text", text: JSON.stringify(output, null, 2) }],
          structuredContent: output,
        };
      } catch (error) {
        return errorResult(error);
      }
    },
  );

  server.registerTool(
    "doctor",
    {
      title: "Project health check",
      description:
        "Run the whole read-only health check on a project, like `envsentinel doctor`: schema, env file, validation, git hygiene, generated example/types, and an optional secret scan. " +
        "Every check is independent, so one broken file still returns a full report with per-check status (ok / warn / error / skipped), a message, and concrete next steps. " +
        "Returns metadata only, never env values. Runs locally; no network access.",
      inputSchema: z.object({
        root: rootSchema,
        schema: schemaPathSchema,
        env: z.string().optional().describe("Env file path relative to root. Default: .env."),
        example: z.string().optional().describe("Example file path relative to root. Default: .env.example."),
        types: z.string().optional().describe("Generated types path relative to root. Default: env.d.ts."),
        scan: z.boolean().optional().describe("Also scan the tree for leaked secrets. Default: false."),
        strict: z.boolean().optional().describe("Treat warnings as failures. Default: false."),
      }),
      outputSchema: z.object({
        ok: z.boolean(),
        checks: z.array(
          z.object({
            id: z.string(),
            status: z.enum(["ok", "warn", "error", "skipped"]),
            message: z.string(),
            details: z.array(z.string()).optional(),
          }),
        ),
      }),
      annotations: READ_ONLY,
    },
    async (input) => {
      try {
        const output = doctorProject(input);
        return {
          content: [{ type: "text", text: JSON.stringify(output, null, 2) }],
          structuredContent: output,
        };
      } catch (error) {
        return errorResult(error);
      }
    },
  );

  return server;
}

/**
 * Start the stdio MCP server. stdout is reserved for protocol messages;
 * diagnostics go to stderr.
 */
export function runMcpServer(): void {
  serveStdio(createMcpServer, {
    onerror: (error) => {
      console.error(`envsentinel mcp: ${error.message}`);
    },
  });
}
