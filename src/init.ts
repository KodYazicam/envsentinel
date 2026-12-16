import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { stripBom } from "./project.js";
import { parseEnvEntries } from "./parse.js";
import { scanText } from "./scan.js";
import { coerce, type EnvSchema, type FieldSchema } from "./schema.js";

/**
 * Key-name heuristic for fields that usually hold credentials. Only the name
 * is inspected: values are never read into the schema.
 */
const SECRET_KEY =
  /(?:^|_)(?:SECRET|TOKEN|PASSWORD|PASSWD|PWD|PASSPHRASE|CREDENTIALS?|AUTH|DSN|SALT|SIGNING|ENCRYPTION)(?:_|$)|(?:API|PRIVATE|ACCESS|SECRET|ENCRYPTION)_?KEY/i;

/** Plain decimal numbers; `0x10` and `Infinity` stay strings. */
const DECIMAL = /^-?(?:\d+|\d*\.\d+)(?:[eE][+-]?\d+)?$/;

function accepts(value: string, field: FieldSchema): boolean {
  try {
    coerce(value, field);
    return true;
  } catch {
    return false;
  }
}

/**
 * Infer one schema field from a single env assignment. The value is used only
 * to pick a type: it is never stored as a default, so a real secret cannot end
 * up in a schema that gets committed.
 */
export function inferField(key: string, value: string, description?: string): FieldSchema {
  const secret = SECRET_KEY.test(key);
  if (value === "") {
    return {
      type: "string",
      required: false,
      ...(secret ? { secret: true } : {}),
      ...(description ? { description } : {}),
    };
  }

  let type: FieldSchema["type"];
  if (/^(?:true|false|yes|no|on|off)$/i.test(value)) type = "boolean";
  else if (DECIMAL.test(value) && Number.isFinite(Number(value))) type = "number";
  else if (/^[{\[]/.test(value.trim()) && accepts(value, { type: "json" })) type = "json";
  else if (accepts(value, { type: "url" })) type = "url";
  else if (accepts(value, { type: "email" })) type = "email";
  else type = "string";

  return {
    type,
    required: true,
    ...(type === "string" && secret ? { secret: true } : {}),
    ...(description ? { description } : {}),
  };
}

/**
 * URL userinfo (`scheme://user:password@host`) is a credential even when no
 * scanner pattern matches it, and it is a common way to paste a database URL
 * into a comment.
 */
const URL_CREDENTIAL = /[a-z][a-z0-9+.-]*:\/\/[^\s/@]*@/i;

/**
 * The description is committed inside env.schema.json, so it must never carry
 * a credential. A comment block that contains a secret-shaped token (checked
 * with the scanner), an assignment (`KEY=value`, which can hold anything), or
 * a URL with embedded userinfo is dropped entirely; ordinary prose is kept.
 */
function safeDescription(description: string | undefined): string | undefined {
  if (!description) return undefined;
  if (scanText("<comment>", description).length > 0) return undefined;
  if (/(?:^|\s)[A-Za-z_][A-Za-z0-9_]*\s*=/.test(description)) return undefined;
  if (URL_CREDENTIAL.test(description)) return undefined;
  return description;
}

export function schemaFromEnv(source: string, name?: string): EnvSchema {
  // A Map keeps every key, including "__proto__" and "constructor"; a later
  // assignment for the same key wins, matching parseEnv.
  const fields = new Map<string, FieldSchema>();
  for (const entry of parseEnvEntries(source)) {
    fields.set(entry.key, inferField(entry.key, entry.value, safeDescription(entry.description)));
  }
  return { ...(name ? { name } : {}), fields: Object.fromEntries(fields) };
}

/** package.json "name" as the schema label, or undefined when there is none. */
export function defaultSchemaName(cwd: string): string | undefined {
  try {
    const pkg = JSON.parse(stripBom(readFileSync(resolve(cwd, "package.json"), "utf8"))) as { name?: unknown };
    if (typeof pkg.name === "string" && pkg.name.trim()) return pkg.name;
  } catch {
    // No package.json (or invalid JSON): the schema simply has no name.
  }
  return undefined;
}
