import { convertJsonSchema, isJsonSchema } from "./json-schema.js";
import { formatEnvValue, ownValue, characterLength, isWellFormedString, toWellFormedString } from "./parse.js";
import { patternSamples } from "./pattern.js";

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
  /** Inclusive numeric bounds, for `number` fields only. */
  min?: number;
  max?: number;
  /** Reject a fractional value, for `number` fields only (JSON Schema `integer`). */
  integer?: boolean;
  /** Bounds on the raw value string, for textual fields (`number`/`boolean` are rejected). */
  minLength?: number;
  maxLength?: number;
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

/** A generated example longer than this is not a useful placeholder. */
const MAX_GENERATED_LENGTH = 64 * 1024;
const TRUE = new Set(["1", "true", "yes", "on"]);
const FALSE = new Set(["0", "false", "no", "off"]);
const TYPES: EnvType[] = ["string", "number", "boolean", "url", "email", "enum", "json"];
const FIELD_KEYS = new Set(["type", "required", "default", "values", "secret", "description", "pattern", "min", "max", "integer", "minLength", "maxLength"]);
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
    // min/max are numeric bounds and only make sense on a number field; a
    // bound that is silently ignored would be worse than a schema error.
    for (const bound of ["min", "max"] as const) {
      const value = field[bound];
      if (value === undefined) continue;
      if (typeof value !== "number" || !Number.isFinite(value)) {
        throw new Error(`${label}: "${bound}" must be a finite number`);
      }
      if (field.type !== "number") {
        throw new Error(`${label}: "${bound}" is only allowed for number fields`);
      }
    }
    if (
      typeof field.min === "number" &&
      typeof field.max === "number" &&
      field.min > field.max
    ) {
      throw new Error(`${label}: "min" must not be greater than "max"`);
    }
    if (field.integer !== undefined && typeof field.integer !== "boolean") {
      throw new Error(`${label}: "integer" must be a boolean`);
    }
    if (field.integer === true && field.type !== "number") {
      throw new Error(`${label}: "integer" is only allowed for number fields`);
    }
    // Length bounds apply to the raw value string, like pattern, but only to
    // textual types: a number or boolean has no meaningful raw length.
    for (const bound of ["minLength", "maxLength"] as const) {
      const value = field[bound];
      if (value === undefined) continue;
      if (typeof value !== "number" || !Number.isInteger(value) || value < 0) {
        throw new Error(`${label}: "${bound}" must be a non-negative integer`);
      }
      if (field.type === "number" || field.type === "boolean") {
        throw new Error(`${label}: "${bound}" is only allowed for textual fields (string, url, email, enum, json)`);
      }
    }
    if (
      typeof field.minLength === "number" &&
      typeof field.maxLength === "number" &&
      field.minLength > field.maxLength
    ) {
      throw new Error(`${label}: "minLength" must not be greater than "maxLength"`);
    }
    if (field.maxLength === 0 && field.required !== false) {
      throw new Error(
        `${label}: "maxLength": 0 allows only an empty value, which counts as missing; set "required": false`,
      );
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
      // A lone surrogate cannot be written to a UTF-8 env file: it becomes
      // U+FFFD, so the member could never be assigned and the example would
      // not validate against the schema it was generated from.
      values.forEach((value, index) => {
        if (!isWellFormedString(value)) {
          throw new Error(
            `${label}: "values[${index}]" contains an unpaired surrogate, which cannot be written to a UTF-8 env file`,
          );
        }
      });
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
      min: field.min as number | undefined,
      max: field.max as number | undefined,
      integer: field.integer as boolean | undefined,
      minLength: field.minLength as number | undefined,
      maxLength: field.maxLength as number | undefined,
    };
    if (parsed.default !== undefined) {
      // Same reason as an enum member: the default is written to an env file,
      // and JSON can spell a lone surrogate that UTF-8 cannot carry.
      if (!isWellFormedString(parsed.default)) {
        throw new Error(
          `${label}: "default" contains an unpaired surrogate, which cannot be written to a UTF-8 env file`,
        );
      }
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
  // The length bounds also see the raw string, like pattern, counted in
  // characters (code points): an emoji is one character, not two.
  if (field.minLength !== undefined || field.maxLength !== undefined) {
    const length = characterLength(value);
    if (field.minLength !== undefined && length < field.minLength) {
      throw new Error(`shorter than ${field.minLength} characters`);
    }
    if (field.maxLength !== undefined && length > field.maxLength) {
      throw new Error(`longer than ${field.maxLength} characters`);
    }
  }
  switch (field.type) {
    case "number": {
      if (value.trim() === "") throw new Error("not a number");
      const n = Number(value);
      if (!Number.isFinite(n)) throw new Error("not a number");
      if (field.integer === true && !Number.isInteger(n)) throw new Error("not an integer");
      if (field.min !== undefined && n < field.min) throw new Error(`less than ${field.min}`);
      if (field.max !== undefined && n > field.max) throw new Error(`greater than ${field.max}`);
      return n;
    }
    case "boolean": {
      const lower = value.toLowerCase();
      if (TRUE.has(lower)) return true;
      if (FALSE.has(lower)) return false;
      throw new Error("not a boolean (use true/false, 1/0, yes/no)");
    }
    case "url": {
      // new URL() strips leading/trailing C0 controls and spaces, and tabs and
      // newlines anywhere. Validating the cleaned-up URL while keeping the raw
      // string would hand downstream consumers a value that no longer parses
      // the same way, so require the value to be exactly what was parsed.
      if (/^[\u0000-\u0020]|[\u0000-\u0020]$|[\t\n\r]/.test(value)) {
        throw new Error("url contains control characters or surrounding whitespace");
      }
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
  // A lone surrogate is written as U+FFFD: replace it first so the generated
  // text matches the file on disk and --check does not stay stale forever.
  const single = toWellFormedString(value).replace(/[\r\n]+/g, " ").trim();
  return single ? `# ${single}` : "#";
}

export function typesFromSchema(schema: EnvSchema): string {
  const fields = Object.entries(schema.fields)
    .map(([key, field]) => {
      // An empty default is no default: check treats an empty value as
      // missing, so validateEnv never produces a value for such a field.
      const optional =
        field.required === false && (field.default === undefined || field.default === "");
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

/**
 * The nicest placeholder for a field when no constraint gets in the way:
 * provider-aware URLs, the first usable enum value, and so on. Length bounds
 * are applied here, but `pattern` is not - the caller filters the result.
 */
function preferredPlaceholder(key: string, field: FieldSchema): string {
  const blob = `${key} ${field.description ?? ""}`.toLowerCase();
  if (field.type === "url") {
    // Most specific service first, then generic database names.
    let url: string;
    if (/mongo/.test(blob)) url = "mongodb://localhost:27017/app";
    else if (/mysql|mariadb/.test(blob)) url = "mysql://user:pass@localhost:3306/app";
    else if (/redis/.test(blob)) url = "redis://localhost:6379";
    else if (/postgres|pgsql|database|db_url/.test(blob)) url = "postgres://user:pass@localhost:5432/app";
    else if (/supabase/.test(blob)) url = "https://project.supabase.co";
    else if (/sentry/.test(blob)) url = "https://public-key@o0.ingest.sentry.io/0";
    else if (/github/.test(blob)) url = "https://api.github.com";
    else if (/gitlab/.test(blob)) url = "https://gitlab.com";
    else if (/openai/.test(blob)) url = "https://api.openai.com/v1";
    else if (/anthropic/.test(blob)) url = "https://api.anthropic.com";
    else if (/stripe/.test(blob)) url = "https://api.stripe.com";
    else if (/slack/.test(blob)) url = "https://slack.com/api";
    else if (/discord/.test(blob)) url = "https://discord.com/api";
    else url = "https://example.com";
    return fitLength(url, field);
  }
  switch (field.type) {
    case "boolean":
      return "false";
    case "number":
      return String(clampNumber(0, field));
    case "email":
      return fitLength("dev@example.com", field);
    case "enum": {
      // An empty enum value is valid in the schema but counts as missing in
      // check, so prefer the first non-empty value the length bounds accept.
      const values = field.values ?? [];
      return (
        values.find((value) => value !== "" && fitsLength(value, field)) ??
        values.find((value) => value !== "") ??
        values[0] ??
        ""
      );
    }
    case "json":
      return fitLength("{}", field);
    default:
      // check rejects an empty required variable, so a plain required string
      // gets the same non-empty placeholder as a secret. Optional strings can
      // stay empty.
      return fitLength(field.secret || field.required !== false ? "change-me" : "", field);
  }
}

/** Whether a candidate satisfies every constraint `coerce` would check. */
function acceptsPlaceholder(value: string, field: FieldSchema): boolean {
  if (field.required !== false && value === "") return false;
  const length = characterLength(value);
  if (field.minLength !== undefined && length < field.minLength) return false;
  if (field.maxLength !== undefined && length > field.maxLength) return false;
  try {
    coerce(value, field);
    return true;
  } catch {
    return false;
  }
}

/** One line for an error message; schema metadata only, never an env value. */
function describeConstraints(field: FieldSchema): string {
  const parts = [`type ${field.type}`];
  if (field.values !== undefined) parts.push(`values ${JSON.stringify(field.values)}`);
  if (field.pattern !== undefined) parts.push(`pattern ${field.pattern}`);
  if (field.minLength !== undefined) parts.push(`minLength ${field.minLength}`);
  if (field.maxLength !== undefined) parts.push(`maxLength ${field.maxLength}`);
  if (field.min !== undefined) parts.push(`min ${field.min}`);
  if (field.max !== undefined) parts.push(`max ${field.max}`);
  if (field.integer) parts.push("integer");
  return parts.join(", ");
}

function padUrl(url: string, min: number): string {
  const base = url.endsWith("/") ? url : `${url}/`;
  return base.length >= min ? base : base + "x".repeat(min - base.length);
}

/** The shortest valid email of at least `min` characters, if one exists. */
function emailOfLength(min: number): string {
  const shortest = "a@b.c";
  if (min <= shortest.length) return shortest;
  // Grow the domain, not the local part: isEmail caps the local part at 64.
  return `a@b.c${"x".repeat(min - shortest.length)}`;
}

/** Values that give the type a chance even when the preferred one fails. */
function typeFallbacks(field: FieldSchema): string[] {
  const min = field.minLength ?? 0;
  const values: string[] = [];
  switch (field.type) {
    case "url":
      for (const url of [
        "https://example.com",
        "https://a.co",
        "http://a",
        "https://x.y",
        "sqlite:a",
        "postgres://u:p@h/db",
      ]) {
        values.push(url);
        if (min > url.length) values.push(padUrl(url, min));
      }
      break;
    case "email":
      values.push("a@b.c", "dev@example.com", emailOfLength(Math.max(5, min)));
      break;
    case "json":
      values.push(
        "{}",
        "[]",
        "0",
        "null",
        '"a"',
        '{"a":1}',
        '{"a": 1}',
        "[1,2]",
        "true",
        "false",
      );
      if (min > 0) {
        values.push(`0${" ".repeat(Math.max(0, min - 1))}`);
        values.push(`{}${" ".repeat(Math.max(0, min - 2))}`);
      }
      break;
    case "number":
      values.push("0", "1", "-1", "42", "1000", "1234");
      if (field.min !== undefined) {
        values.push(String(field.min));
        if (field.integer) values.push(String(Math.ceil(field.min)));
      }
      if (field.max !== undefined) {
        values.push(String(field.max));
        if (field.integer) values.push(String(Math.floor(field.max)));
      }
      break;
    case "boolean":
      values.push("false", "true", "0", "1", "no", "yes", "off", "on");
      break;
    case "enum":
      values.push(...(field.values ?? []));
      break;
    default:
      values.push("change-me", "example", "value", "test", "x", "a", "A", "0");
      if (min > 0) {
        for (const seed of ["a", "x", "A", "0"]) {
          values.push(seed.repeat(Math.ceil(min / seed.length)).slice(0, min));
        }
      }
      break;
  }
  return values;
}

/**
 * Extend a pattern-derived sample so it can satisfy the field type as well.
 * The pattern is re-checked by acceptsPlaceholder, so a wrong guess is simply
 * discarded; this only widens the candidate list.
 */
function completeSample(sample: string, field: FieldSchema): string | undefined {
  switch (field.type) {
    case "url": {
      // "rediss://" is a scheme with no host: add one, keeping the sample as
      // a prefix so an unanchored pattern still matches.
      const authority = /^[a-z][a-z0-9+.-]*:\/\/$/i.test(sample)
        ? `${sample}localhost:6379`
        : /^[a-z][a-z0-9+.-]*:$/i.test(sample)
          ? `${sample}//localhost:6379`
          : undefined;
      if (authority === undefined) return undefined;
      // sqlite URLs are path-based: a host alone leaves an empty pathname.
      return /^sqlite:/i.test(authority) ? `${authority}/app.db` : authority;
    }
    case "email":
      return sample.includes("@") ? `${sample}example.com` : `${sample}@example.com`;
    case "json":
      // A sample that is already a JSON value needs no completion; one that
      // is not cannot be made one without breaking an anchored pattern.
      try {
        JSON.parse(sample);
        return sample;
      } catch {
        return undefined;
      }
    default:
      return undefined;
  }
}

/**
 * Build an example value that the schema accepts: the preferred placeholder
 * first, then pattern-derived samples, then type-specific fallbacks. Every
 * candidate is verified with the same coerce() the CLI uses, so `example`
 * cannot write a file `check` rejects. When nothing works (an unsatisfiable
 * schema), a required field is a clear error instead of an invalid line; an
 * optional field can always fall back to the empty value.
 */
function placeholderFor(key: string, field: FieldSchema): string {
  // Padding to a huge minLength would allocate gigabytes; a default can still
  // describe such a field, and an optional one is allowed to stay empty.
  if ((field.minLength ?? 0) > MAX_GENERATED_LENGTH) {
    if (field.required === false) return "";
    throw new Error(
      `cannot generate an example value for field ${key} (${describeConstraints(field)}); ` +
        `add a "default" that satisfies it`,
    );
  }
  const candidates: string[] = [];
  const add = (value: string | undefined): void => {
    if (value !== undefined && !candidates.includes(value)) candidates.push(value);
  };
  add(preferredPlaceholder(key, field));
  for (const value of field.values ?? []) add(value);
  if (field.pattern !== undefined) {
    for (const sample of patternSamples(field.pattern, {
      minLength: field.minLength,
      maxLength: field.maxLength,
    })) {
      add(sample);
      // A pattern often constrains only a prefix (`^rediss://`): extend the
      // sample so the field type can accept it too.
      add(completeSample(sample, field));
    }
  }
  for (const value of typeFallbacks(field)) add(value);
  const accepted = candidates.find((value) => acceptsPlaceholder(value, field));
  if (accepted !== undefined) return accepted;
  if (field.required === false) return "";
  throw new Error(
    `cannot generate an example value for field ${key} (${describeConstraints(field)}); ` +
      `add a "default" that satisfies it`,
  );
}

function clampNumber(value: number, field: FieldSchema): number {
  if (field.integer) value = Math.ceil(value);
  if (field.min !== undefined && value < field.min) {
    value = field.integer ? Math.ceil(field.min) : field.min;
  }
  if (field.max !== undefined && value > field.max) {
    value = field.integer ? Math.floor(field.max) : field.max;
  }
  return value;
}

function fitsLength(value: string, field: FieldSchema): boolean {
  const length = characterLength(value);
  return (
    (field.minLength === undefined || length >= field.minLength) &&
    (field.maxLength === undefined || length <= field.maxLength)
  );
}

/**
 * Adjust a placeholder to the field's length bounds, so the generated example
 * still validates. Padding goes where it cannot break the value: a URL path,
 * the local part of an email, trailing whitespace in JSON.
 */
function fitLength(value: string, field: FieldSchema): string {
  const { minLength, maxLength } = field;
  if (maxLength !== undefined && characterLength(value) > maxLength) {
    if (field.type === "url") value = "http://a";
    else if (field.type === "email") value = "a@b.c";
    else if (field.type === "json") value = maxLength >= 2 ? "{}" : maxLength === 1 ? "0" : "";
    // Slice by code points: cutting a surrogate pair in half would leave a
    // lone surrogate in the generated file.
    else value = [...value].slice(0, maxLength).join("");
  }
  const length = characterLength(value);
  if (minLength === undefined || length >= minLength) return value;
  const needed = minLength - length;
  switch (field.type) {
    case "url": {
      const base = value.endsWith("/") ? value : `${value}/`;
      const missing = minLength - characterLength(base);
      return missing <= 0 ? base : base + "x".repeat(missing);
    }
    case "email": {
      const at = value.indexOf("@");
      const pad = "x".repeat(needed);
      return at < 0 ? value + pad : `${value.slice(0, at)}${pad}${value.slice(at)}`;
    }
    case "json":
      return value + " ".repeat(needed);
    default:
      return value + "x".repeat(needed);
  }
}

function sanitizeComment(value: string): string {
  return toWellFormedString(value).replaceAll("*/", "*∕").replace(/[\r\n]+/g, " ");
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
