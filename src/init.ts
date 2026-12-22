import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { stripBom } from "./project.js";
import { parseEnvEntries } from "./parse.js";
import { looksLikeSecretKey, scanText } from "./scan.js";
import { coerce, type EnvSchema, type FieldSchema } from "./schema.js";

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
  // Only the name is inspected: values are never read into the schema.
  const secret = looksLikeSecretKey(key);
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
    // A key that looks secret stays secret whatever type its value suggests:
    // the flag is metadata for consumers, not just a string placeholder switch.
    ...(secret ? { secret: true } : {}),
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
 * A `key: value` pair inside prose, the shape of `# password: hunter2`. Only a
 * credential-looking key drops the block; `# HTTP port: 3000` is documentation.
 * Global, so every pair in the prose is checked, not only the first one: the
 * value is not consumed (only a lookahead requires it), so `# notes: see
 * token: hunter2` yields both `notes` and `token` instead of hiding the second
 * pair inside the first match. A punctuation boundary (`{password: ...}`,
 * `"token": ...`) is an assignment too.
 */
const COLON_ASSIGNMENT = /(?<![A-Za-z0-9_.-])(["']?)([A-Za-z_][A-Za-z0-9_.-]*)\1\s*:\s*(?=\S)/g;

/**
 * An assignment in prose, the shape of `# OLD_TOKEN=...` or a URL query
 * `?api_key=...`. The key may use the same separators as a real variable name
 * (`db.password`, `db-password`), and any assignment drops the block: the
 * value can be anything.
 */
const EQUALS_ASSIGNMENT = /(?<![A-Za-z0-9_.-])(["']?)[A-Za-z_][A-Za-z0-9_.-]*\1\s*=/;

/**
 * A scan-suppression marker has no meaning in a schema description, but the
 * scanner honors it: `# rotate sk-... envsentinel-ignore` would hide the
 * secret from the check below and the comment would be committed. The markers
 * are stripped before scanning, never from the kept description.
 */
const IGNORE_MARKER = /envsentinel-ignore[\w-]*/g;

/**
 * The description is committed inside env.schema.json, so it must never carry
 * a credential. A comment block that contains a secret-shaped token (checked
 * with the scanner), an assignment (`KEY=value`, which can hold anything), a
 * credential-style `key: value` line, or a URL with embedded userinfo is
 * dropped entirely; ordinary prose is kept.
 */
function safeDescription(description: string | undefined): string | undefined {
  if (!description) return undefined;
  if (scanText("<comment>", description.replace(IGNORE_MARKER, "")).length > 0) return undefined;
  if (EQUALS_ASSIGNMENT.test(description)) return undefined;
  if (URL_CREDENTIAL.test(description)) return undefined;
  // Every pair is inspected: an ordinary one earlier in the prose must not
  // hide a credential one later. matchAll iterates a copy, so the shared `g`
  // regex keeps no state between calls.
  for (const colon of description.matchAll(COLON_ASSIGNMENT)) {
    if (looksLikeSecretKey(colon[2]) || /^key$/i.test(colon[2])) return undefined;
  }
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
