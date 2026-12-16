import { convertJsonSchema, isJsonSchema } from "./json-schema.js";
import { formatEnvValue, ownValue } from "./parse.js";

export type EnvType = "string" | "number" | "boolean" | "url" | "email" | "enum" | "json";

export interface FieldSchema {
  type: EnvType;
  required?: boolean;
  default?: string;
  values?: string[];
  secret?: boolean;
  description?: string;
  /** Regular expression the raw value must match, before coercion. */
  pattern?: string;
}

export interface EnvSchema {
  $schema?: string;
  name?: string;
  fields: Record<string, FieldSchema>;
}

export interface Issue {
  key: string;
  message: string;
  severity: "error" | "warning";
  /** 1-based line in the env file, when the CLI can attribute one. */
  line?: number;
}

const TRUE = new Set(["1", "true", "yes", "on"]);
const FALSE = new Set(["0", "false", "no", "off"]);
const TYPES: EnvType[] = ["string", "number", "boolean", "url", "email", "enum", "json"];
const FIELD_KEYS = new Set(["type", "required", "default", "values", "secret", "description", "pattern"]);
const URL_SCHEMES = new Set(["http:", "https:", "postgres:", "postgresql:", "mysql:", "mongodb:", "mongo:", "redis:", "rediss:", "amqp:", "amqps:", "sqlite:"]);

function isEmail(value: string): boolean {
  if (value.length > 254) return false;
  const at = value.indexOf("@");
  if (at <= 0 || at !== value.lastIndexOf("@")) return false;
  const local = value.slice(0, at);
  const domain = value.slice(at + 1);
  if (!local || !domain || local.length > 64 || domain.length > 253) return false;
  if (local.startsWith(".") || local.endsWith(".") || local.includes("..")) return false;
  if (domain.startsWith(".") || domain.endsWith(".") || domain.includes("..")) return false;
  if (domain.lastIndexOf(".") <= 0) return false;
  for (const char of local) {
    const code = char.charCodeAt(0);
    if (code <= 32 || code === 127 || char === "@") return false;
  }
  for (const char of domain) {
    const code = char.charCodeAt(0);
    if (code <= 32 || code === 127) return false;
  }
  return true;
}

export function parseSchema(raw: unknown, source = "schema"): EnvSchema {
  // A standard JSON Schema has no "fields" map. Convert it first and then run
  // the result through the same validation as a native envsentinel schema.
  if (isJsonSchema(raw)) raw = convertJsonSchema(raw, source);
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new Error(`${source}: expected a JSON object with a "fields" map`);
  }
  const data = raw as Record<string, unknown>;
  if (!data.fields || typeof data.fields !== "object" || Array.isArray(data.fields)) {
    throw new Error(`${source}: missing "fields" object`);
  }
  if (data.$schema !== undefined && typeof data.$schema !== "string") {
    throw new Error(`${source}: "$schema" must be a string`);
  }
  if (data.name !== undefined && typeof data.name !== "string") {
    throw new Error(`${source}: "name" must be a string`);
  }
  // A Map keeps every field name, including "__proto__" and "constructor".
  const fields = new Map<string, FieldSchema>();
  for (const [key, value] of Object.entries(data.fields as Record<string, unknown>)) {
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) {
      throw new Error(`${source}: invalid field name "${key}"`);
    }
    if (!value || typeof value !== "object" || Array.isArray(value)) {
      throw new Error(`${source}: field ${key} must be an object`);
    }
    const field = value as Record<string, unknown>;
    const label = `${source}: field ${key}`;
    for (const name of Object.keys(field)) {
      if (!FIELD_KEYS.has(name)) {
        throw new Error(
          `${label}: unknown property "${name}" (allowed: ${[...FIELD_KEYS].join(", ")})`,
        );
      }
    }
    if (!TYPES.includes(field.type as EnvType)) {
      throw new Error(`${label} has unknown type "${String(field.type)}"`);
    }
    for (const flag of ["required", "secret"] as const) {
      if (field[flag] !== undefined && typeof field[flag] !== "boolean") {
        throw new Error(`${label}: "${flag}" must be a boolean`);
      }
    }
    if (field.default !== undefined && typeof field.default !== "string") {
      throw new Error(`${label}: "default" must be a string`);
    }
    if (field.description !== undefined && typeof field.description !== "string") {
      throw new Error(`${label}: "description" must be a string`);
    }
    if (field.pattern !== undefined) {
      if (typeof field.pattern !== "string") {
        throw new Error(`${label}: "pattern" must be a string`);
      }
      try {
        new RegExp(field.pattern);
      } catch (error) {
        throw new Error(`${label}: invalid "pattern" (${(error as Error).message})`);
      }
    }
    let values: string[] | undefined;
    if (field.values !== undefined) {
      if (!Array.isArray(field.values) || field.values.some((item) => typeof item !== "string")) {
        throw new Error(`${label}: "values" must be an array of strings`);
      }
      values = field.values as string[];
    }
    if (field.type === "enum") {
      if (!values || values.length === 0) {
        throw new Error(`${label} (enum) needs a non-empty "values" array`);
      }
      if (new Set(values).size !== values.length) {
        throw new Error(`${label} (enum) has duplicate "values"`);
      }
    } else if (values !== undefined) {
      throw new Error(`${label}: "values" is only allowed for enum fields`);
    }
    const parsed: FieldSchema = {
      type: field.type as EnvType,
      required: field.required as boolean | undefined,
      default: field.default as string | undefined,
      values,
      secret: field.secret as boolean | undefined,
      description: field.description as string | undefined,
      pattern: field.pattern as string | undefined,
    };
    if (parsed.default !== undefined) {
      try {
        coerce(parsed.default, parsed);
      } catch (error) {
        throw new Error(`${label}: invalid default (${(error as Error).message})`);
      }
    }
    fields.set(key, parsed);
  }
  return {
    $schema: data.$schema as string | undefined,
    name: data.name as string | undefined,
    fields: Object.fromEntries(fields),
  };
}

export function coerce(value: string, field: FieldSchema): unknown {
  // The pattern sees the value as written, before any type coercion, so it
  // works for every field type ("^\\d+$" on a number field is meaningful).
  if (field.pattern !== undefined && !new RegExp(field.pattern).test(value)) {
    throw new Error(`does not match pattern ${field.pattern}`);
  }
  switch (field.type) {
    case "number": {
      if (value.trim() === "") throw new Error("not a number");
      const n = Number(value);
      if (!Number.isFinite(n)) throw new Error("not a number");
      return n;
    }
    case "boolean": {
      const lower = value.toLowerCase();
      if (TRUE.has(lower)) return true;
      if (FALSE.has(lower)) return false;
      throw new Error("not a boolean (use true/false, 1/0, yes/no)");
    }
    case "url": {
      let url: URL;
      try {
        url = new URL(value);
      } catch {
        throw new Error("not a url");
      }
      if (!url.protocol || url.protocol === ":") {
        throw new Error("not a url");
      }
      if (!URL_SCHEMES.has(url.protocol)) {
        throw new Error(`url scheme "${url.protocol}" is not allowed`);
      }
      // sqlite URLs are path-based (`sqlite:./app.db`, `sqlite::memory:`), so a
      // host is not required. Every other allowed scheme needs an authority.
      if (url.protocol === "sqlite:") {
        if (!url.pathname) throw new Error("not a url");
      } else if (!url.host) {
        throw new Error("not a url");
      }
      return value;
    }
    case "email": {
      if (!isEmail(value)) throw new Error("not an email");
      return value;
    }
    case "enum": {
      if (!field.values?.includes(value)) {
        throw new Error(`expected one of: ${(field.values ?? []).join(", ")}`);
      }
      return value;
    }
    case "json": {
      // JSON.parse error messages can embed a snippet of the input on Node 22+.
      // Values must never reach check/--json/MCP output, so keep this generic.
      try {
        return JSON.parse(value);
      } catch {
        throw new Error("not valid JSON");
      }
    }
    default:
      return value;
  }
}

export function validateEnv(
  env: Record<string, string | undefined>,
  schema: EnvSchema,
): { ok: boolean; values: Record<string, unknown>; issues: Issue[] } {
  const issues: Issue[] = [];
  const values = new Map<string, unknown>();
  for (const [key, field] of Object.entries(schema.fields)) {
    const assigned = ownValue(env, key);
    const raw = assigned === undefined || assigned === "" ? field.default : assigned;
    if (raw === undefined || raw === "") {
      if (field.required !== false) {
        issues.push({ key, message: "missing required variable", severity: "error" });
      }
      continue;
    }
    try {
      values.set(key, coerce(raw, field));
    } catch (error) {
      issues.push({
        key,
        message: (error as Error).message,
        severity: "error",
      });
    }
  }
  for (const key of Object.keys(env)) {
    if (env[key] === undefined) continue;
    if (!Object.hasOwn(schema.fields, key) && key.trim()) {
      issues.push({
        key,
        message: "variable is not declared in the schema",
        severity: "warning",
      });
    }
  }
  return {
    ok: issues.every((i) => i.severity !== "error"),
    values: Object.fromEntries(values),
    issues,
  };
}

export function exampleFromSchema(schema: EnvSchema): string {
  const lines = [
    `# generated by envsentinel — https://github.com/KodYazicam/envsentinel`,
    schema.name ? commentLine(schema.name) : "",
  ].filter(Boolean);
  for (const [key, field] of Object.entries(schema.fields)) {
    if (field.description) lines.push(commentLine(field.description));
    // An empty default is no better than no default: check treats an empty
    // value as missing, so the generated line would not validate.
    const placeholder =
      field.default ||
      placeholderFor(key, field);
    lines.push(`${key}=${formatEnvValue(placeholder)}`);
  }
  return `${lines.join("\n")}\n`;
}

function commentLine(value: string): string {
  const single = value.replace(/[\r\n]+/g, " ").trim();
  return single ? `# ${single}` : "#";
}

export function typesFromSchema(schema: EnvSchema): string {
  const fields = Object.entries(schema.fields)
    .map(([key, field]) => {
      const optional = field.required === false && field.default === undefined;
      const ts = tsType(field);
      const comment = field.description ? `  /** ${sanitizeComment(field.description)} */\n` : "";
      return `${comment}  ${key}${optional ? "?" : ""}: ${ts};`;
    })
    .join("\n");
  const processFields = Object.entries(schema.fields)
    .map(([key]) => `    ${key}?: string;`)
    .join("\n");
  return `/* generated by envsentinel — https://github.com/KodYazicam/envsentinel */\nexport interface Env {\n${fields}\n}\n\ndeclare global {\n  namespace NodeJS {\n    interface ProcessEnv {\n${processFields}\n    }\n  }\n}\nexport {};\n`;
}

function placeholderFor(key: string, field: FieldSchema): string {
  const blob = `${key} ${field.description ?? ""}`.toLowerCase();
  if (field.type === "url") {
    // Most specific service first, then generic database names.
    if (/mongo/.test(blob)) return "mongodb://localhost:27017/app";
    if (/mysql|mariadb/.test(blob)) return "mysql://user:pass@localhost:3306/app";
    if (/redis/.test(blob)) return "redis://localhost:6379";
    if (/postgres|pgsql|database|db_url/.test(blob)) return "postgres://user:pass@localhost:5432/app";
    if (/supabase/.test(blob)) return "https://project.supabase.co";
    if (/sentry/.test(blob)) return "https://public-key@o0.ingest.sentry.io/0";
    if (/github/.test(blob)) return "https://api.github.com";
    if (/gitlab/.test(blob)) return "https://gitlab.com";
    if (/openai/.test(blob)) return "https://api.openai.com/v1";
    if (/anthropic/.test(blob)) return "https://api.anthropic.com";
    if (/stripe/.test(blob)) return "https://api.stripe.com";
    if (/slack/.test(blob)) return "https://slack.com/api";
    if (/discord/.test(blob)) return "https://discord.com/api";
    return "https://example.com";
  }
  switch (field.type) {
    case "boolean":
      return "false";
    case "number":
      return "0";
    case "email":
      return "dev@example.com";
    case "enum": {
      // An empty enum value is valid in the schema but counts as missing in
      // check, so prefer the first non-empty value for the example.
      const values = field.values ?? [];
      return values.find((value) => value !== "") ?? values[0] ?? "";
    }
    case "json":
      return "{}";
    default:
      // check rejects an empty required variable, so a plain required string
      // gets the same non-empty placeholder as a secret. Optional strings can
      // stay empty.
      return field.secret || field.required !== false ? "change-me" : "";
  }
}

function sanitizeComment(value: string): string {
  return value.replaceAll("*/", "*∕").replace(/[\r\n]+/g, " ");
}

function tsType(field: FieldSchema): string {
  switch (field.type) {
    case "number":
      return "number";
    case "boolean":
      return "boolean";
    case "json":
      return "unknown";
    case "enum":
      return (field.values ?? []).map((v) => JSON.stringify(v)).join(" | ") || "string";
    default:
      return "string";
  }
}
