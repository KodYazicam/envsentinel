import type { EnvType, FieldSchema } from "./schema.js";
import { characterLength } from "./parse.js";

/**
 * Import the useful subset of a standard JSON Schema (Draft 2020-12) document
 * into the envsentinel field model.
 *
 * Local $ref pointers (#/$defs/..., #/definitions/...) are resolved before
 * conversion; external references and cycles are clear errors. Structural
 * keywords that would change *which* fields exist (allOf, anyOf, oneOf, ...)
 * are rejected instead of silently producing a partial schema. Pure validation
 * keywords (pattern, minLength, ...) are not enforced by envsentinel and are
 * documented as ignored.
 */

const UNSUPPORTED = [
  "allOf",
  "anyOf",
  "oneOf",
  "not",
  "if",
  "then",
  "else",
  "patternProperties",
  "dependentSchemas",
  "dependentRequired",
  "propertyNames",
  "unevaluatedProperties",
  "$dynamicRef",
  "$recursiveRef",
] as const;

function fail(source: string, message: string): never {
  throw new Error(`${source}: ${message}`);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

function typeNames(type: unknown): string[] | undefined {
  if (typeof type === "string") return [type];
  if (Array.isArray(type) && type.every((item) => typeof item === "string")) {
    return type as string[];
  }
  return undefined;
}

function hasObjectType(type: unknown): boolean {
  const names = typeNames(type);
  return names === undefined || names.includes("object");
}

/**
 * Whether a `$schema` URI names the JSON Schema dialect. The host is compared
 * whole: a path that merely contains "json-schema.org" is not the dialect
 * identifier (https://example.com/json-schema.org is some other document).
 */
function isJsonSchemaUri(uri: string): boolean {
  let url: URL;
  try {
    url = new URL(uri);
  } catch {
    return false;
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") return false;
  const host = url.hostname.toLowerCase();
  return host === "json-schema.org" || host.endsWith(".json-schema.org");
}

export function isJsonSchema(raw: unknown): boolean {
  if (!isRecord(raw) || raw.fields !== undefined) return false;
  const declared = raw.$schema;
  if (typeof declared === "string" && isJsonSchemaUri(declared)) return true;
  return raw.properties !== undefined && hasObjectType(raw.type);
}

function rejectUnsupported(node: Record<string, unknown>, source: string, label: string): void {
  for (const keyword of UNSUPPORTED) {
    if (node[keyword] !== undefined) {
      fail(source, `${label}: "${keyword}" is not supported; envsentinel schemas describe flat fields`);
    }
  }
}

function enumValue(value: unknown, source: string, label: string): string {
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  return fail(source, `${label}: enum values must be strings, numbers, or booleans`);
}

interface EnumValues {
  values: string[];
  /** Stringified values that came from a string member: string keywords apply. */
  stringMembers: Set<string>;
  /** Stringified values that came from a number member: numeric keywords apply. */
  numberMembers: Set<string>;
  /** Stringified values that came from a boolean member: no keyword narrows them. */
  booleanMembers: Set<string>;
}

function enumFrom(property: Record<string, unknown>, source: string, label: string): EnumValues | undefined {
  let members: unknown[] | undefined;
  if (property.enum !== undefined) {
    if (!Array.isArray(property.enum) || property.enum.length === 0) {
      fail(source, `${label}: "enum" must be a non-empty array`);
    }
    // `null` is how JSON Schema spells "absent"; an env value is a string and
    // the field simply stays unset, so a nullable enum keeps its other members.
    members = property.enum.filter((value) => value !== null);
    if (members.length === 0) {
      fail(source, `${label}: "enum" allows only null, which an env value cannot be`);
    }
  }
  if (property.const !== undefined) {
    if (property.const === null) {
      fail(source, `${label}: "const" is null, which an env value cannot be`);
    }
    // `enum` and `const` both apply: a value has to be a member of the enum
    // and equal to the const, so the effective set is their intersection.
    if (members === undefined) {
      members = [property.const];
    } else {
      const matching = members.filter((member) => member === property.const);
      if (matching.length === 0) {
        fail(source, `${label}: "const" is not one of the "enum" values`);
      }
      members = matching;
    }
  }
  return members === undefined ? undefined : enumValuesOf(members, source, label);
}

function enumValuesOf(members: unknown[], source: string, label: string): EnumValues {
  const values: string[] = [];
  const stringMembers = new Set<string>();
  const numberMembers = new Set<string>();
  const booleanMembers = new Set<string>();
  for (const member of members) {
    const value = enumValue(member, source, label);
    if (typeof member === "string") stringMembers.add(value);
    else if (typeof member === "number") numberMembers.add(value);
    else booleanMembers.add(value);
    // 1 and "1" are distinct JSON Schema members but the same env string.
    if (!values.includes(value)) values.push(value);
  }
  return { values, stringMembers, numberMembers, booleanMembers };
}

function defaultValue(value: unknown, source: string, label: string): string {
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  if (isRecord(value) || Array.isArray(value)) return JSON.stringify(value);
  return fail(source, `${label}: default must be a string, number, boolean, object, or array`);
}

function formatType(format: unknown): EnvType {
  if (format === "email") return "email";
  if (format === "uri" || format === "url" || format === "iri") return "url";
  return "string";
}

/** Deepest `$ref` chain accepted; a cycle is reported before this anyway. */
const MAX_REF_DEPTH = 32;

/**
 * Walk a local JSON Pointer URI fragment (`#/a~1b/c`) from the document root.
 * `~1` is `/` and `~0` is `~`, and the fragment is percent-decoded first.
 */
function pointerTarget(
  root: Record<string, unknown>,
  ref: string,
  source: string,
  label: string,
): unknown {
  // Only the root ("#") and JSON Pointer fragments ("#/...") are supported.
  // A plain-name fragment is a Draft 2020-12 $anchor, which would otherwise be
  // read as the document root.
  if (ref !== "#" && !ref.startsWith("#/")) {
    fail(
      source,
      `${label}: unsupported "$ref" fragment ${JSON.stringify(ref)} (only # and #/... JSON pointers are supported; $anchor is not)`,
    );
  }
  let current: unknown = root;
  for (const rawToken of ref.slice(1).split("/").slice(1)) {
    let token: string;
    try {
      token = decodeURIComponent(rawToken).replaceAll("~1", "/").replaceAll("~0", "~");
    } catch {
      fail(source, `${label}: invalid "$ref" pointer ${JSON.stringify(ref)}`);
    }
    if (Array.isArray(current)) {
      if (!/^\d+$/.test(token) || Number(token) >= current.length) {
        fail(source, `${label}: unresolved "$ref" ${JSON.stringify(ref)}`);
      }
      current = current[Number(token)];
    } else if (isRecord(current) && Object.hasOwn(current, token)) {
      current = current[token];
    } else {
      fail(source, `${label}: unresolved "$ref" ${JSON.stringify(ref)}`);
    }
  }
  return current;
}

/** Deep equality of two schema fragments (JSON values). */
function sameSchema(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (Array.isArray(a) && Array.isArray(b)) {
    return a.length === b.length && a.every((item, index) => sameSchema(item, b[index]));
  }
  if (isRecord(a) && isRecord(b)) {
    const keys = Object.keys(a);
    return (
      keys.length === Object.keys(b).length &&
      keys.every((key) => Object.hasOwn(b, key) && sameSchema(a[key], b[key]))
    );
  }
  return false;
}

/**
 * Keywords that are annotations or document metadata: when a sibling repeats
 * one, the sibling value is the one the reader sees, so overriding is safe.
 */
const OVERRIDABLE = new Set([
  "$schema",
  "$id",
  "$anchor",
  "$comment",
  "$defs",
  "definitions",
  "title",
  "description",
  "default",
  "examples",
  "deprecated",
  "readOnly",
  "writeOnly",
  "format",
]);

/**
 * Combine a resolved `$ref` target with its sibling keywords. Draft 2020-12
 * applies both, so a plain spread is wrong: a sibling `properties` would drop
 * the target's fields and a sibling `required` would lose the target's names.
 * `properties` maps are merged (a name both define must be identical, since
 * envsentinel cannot intersect two schemas) and `required` arrays are united.
 * Annotations keep the sibling override; any other keyword that disagrees is
 * an error instead of silently keeping one side.
 */
function mergeRefSiblings(
  resolved: Record<string, unknown>,
  siblings: Record<string, unknown>,
  source: string,
  label: string,
): Record<string, unknown> {
  const merged: Record<string, unknown> = { ...resolved };
  for (const [key, value] of Object.entries(siblings)) {
    const existing = merged[key];
    if (existing === undefined) {
      merged[key] = value;
    } else if (key === "required" && Array.isArray(existing) && Array.isArray(value)) {
      merged[key] = [...new Set([...existing, ...value])];
    } else if (key === "properties" && isRecord(existing) && isRecord(value)) {
      const properties: Record<string, unknown> = { ...existing };
      for (const [name, schema] of Object.entries(value)) {
        if (Object.hasOwn(properties, name) && !sameSchema(properties[name], schema)) {
          fail(
            source,
            `${label}: "$ref" target and its sibling both define property ${JSON.stringify(name)}; envsentinel cannot intersect them`,
          );
        }
        properties[name] = schema;
      }
      merged[key] = properties;
    } else if (key === "required" || key === "properties") {
      // A malformed sibling value: keep it so the regular validation reports it.
      merged[key] = value;
    } else if (OVERRIDABLE.has(key) || sameSchema(existing, value)) {
      merged[key] = value;
    } else {
      fail(
        source,
        `${label}: "$ref" target and its sibling both set "${key}" differently; envsentinel cannot intersect them`,
      );
    }
  }
  return merged;
}

/**
 * Resolve a local `$ref` against the original document, following chains and
 * rejecting cycles. Sibling keywords are combined with the referenced schema
 * (Draft 2020-12 applies both), so `{ "$ref": "#/$defs/base", "default": "x" }`
 * keeps the override while `properties` and `required` keep both sides.
 */
function resolveRef(
  raw: unknown,
  root: Record<string, unknown>,
  source: string,
  label: string,
  trail: string[] = [],
): unknown {
  if (!isRecord(raw)) return raw;
  const ref = raw.$ref;
  if (ref === undefined) return raw;
  if (typeof ref !== "string") fail(source, `${label}: "$ref" must be a string`);
  if (!ref.startsWith("#")) {
    fail(source, `${label}: only local "$ref" pointers are supported (got ${JSON.stringify(ref)})`);
  }
  if (trail.includes(ref)) {
    fail(source, `${label}: circular "$ref" (${[...trail, ref].join(" -> ")})`);
  }
  if (trail.length >= MAX_REF_DEPTH) fail(source, `${label}: "$ref" chain is too deep`);
  const resolved = resolveRef(pointerTarget(root, ref, source, label), root, source, label, [
    ...trail,
    ref,
  ]);
  const siblings: Record<string, unknown> = { ...raw };
  delete siblings.$ref;
  if (Object.keys(siblings).length === 0) return resolved;
  if (resolved === true) return siblings;
  if (resolved === false) {
    fail(source, `${label}: "$ref" resolves to the boolean schema "false", which allows no value`);
  }
  if (!isRecord(resolved)) fail(source, `${label}: "$ref" must resolve to a schema object`);
  return mergeRefSiblings(resolved, siblings, source, label);
}

function convertProperty(
  key: string,
  raw: unknown,
  required: boolean,
  source: string,
  root: Record<string, unknown>,
): FieldSchema {
  const label = `field ${key}`;
  raw = resolveRef(raw, root, source, label);
  // Draft 2020-12 allows boolean schemas: `true` accepts anything (an env
  // value is still a string), `false` accepts nothing.
  if (raw === true) return { type: "string", required };
  if (raw === false) fail(source, `${label}: boolean schema "false" allows no value`);
  if (!isRecord(raw)) fail(source, `${label} must be an object`);
  const property = raw as Record<string, unknown>;
  rejectUnsupported(property, source, label);

  const declaredNames = typeNames(property.type);
  if (property.type !== undefined && declaredNames === undefined) {
    fail(source, `${label}: "type" must be a string or an array of strings`);
  }
  const declaredTypes = (declaredNames ?? []).filter((name) => name !== "null");
  if (property.type !== undefined && declaredTypes.length === 0) {
    fail(source, `${label}: "type" must include a non-null type`);
  }
  if (declaredTypes.length > 1) {
    fail(source, `${label}: multiple types are not supported (${declaredTypes.join(", ")})`);
  }
  const declared = declaredTypes[0];

  const enumValues = enumFrom(property, source, label);
  let type: EnvType;
  // JSON Schema's integer is number restricted to whole values; the marker
  // keeps that restriction through coercion and example generation.
  let integer: boolean | undefined;
  if (enumValues) {
    type = "enum";
  } else if (declared === undefined) {
    type = property.properties !== undefined || property.items !== undefined ? "json" : "string";
  } else {
    switch (declared) {
      case "string":
        type = formatType(property.format);
        break;
      case "number":
        type = "number";
        break;
      case "integer":
        type = "number";
        integer = true;
        break;
      case "boolean":
        type = "boolean";
        break;
      case "object":
      case "array":
        type = "json";
        break;
      default:
        fail(source, `${label}: unsupported type "${declared}"`);
    }
  }

  const description =
    typeof property.description === "string"
      ? property.description
      : typeof property.title === "string"
        ? property.title
        : undefined;

  // JSON Schema only applies "pattern" to strings. A number or object field
  // keeps its previous behavior and the assertion stays unenforced.
  let pattern: string | undefined;
  if (property.pattern !== undefined) {
    if (typeof property.pattern !== "string") {
      fail(source, `${label}: "pattern" must be a string`);
    }
    // Validate it here, whatever the type: an enum field consumes the pattern
    // into its values and clears it below, so a broken expression would
    // otherwise disappear there while the same pattern on a string field is
    // a clear error.
    try {
      new RegExp(property.pattern);
    } catch (error) {
      fail(source, `${label}: invalid "pattern" (${(error as Error).message})`);
    }
    if (type === "string" || type === "url" || type === "email" || type === "enum") {
      pattern = property.pattern;
    }
  }

  let secret: boolean | undefined;
  if (property.writeOnly === true) secret = true;
  const extension = property["x-envsentinel"];
  if (isRecord(extension) && extension.secret === true) secret = true;

  // JSON Schema applies minimum/maximum to numbers and minLength/maxLength to
  // strings, so a keyword on any other type is ignored (like pattern above).
  let min: number | undefined;
  let max: number | undefined;
  if (type === "number") {
    for (const bound of ["minimum", "maximum"] as const) {
      const value = property[bound];
      if (value === undefined) continue;
      if (typeof value !== "number" || !Number.isFinite(value)) {
        fail(source, `${label}: "${bound}" must be a finite number`);
      }
      if (bound === "minimum") min = value;
      else max = value;
    }
  } else if (type === "enum") {
    // The numeric members of an enum are numbers too, so the bounds apply to
    // them; members that violate them are dropped below and the field itself
    // keeps no bound (parseSchema rejects min/max on an enum field).
    for (const bound of ["minimum", "maximum"] as const) {
      const value = property[bound];
      if (value === undefined) continue;
      if (typeof value !== "number" || !Number.isFinite(value)) {
        fail(source, `${label}: "${bound}" must be a finite number`);
      }
      if (bound === "minimum") min = value;
      else max = value;
    }
  }
  let minLength: number | undefined;
  let maxLength: number | undefined;
  if (type === "string" || type === "url" || type === "email" || type === "enum") {
    for (const bound of ["minLength", "maxLength"] as const) {
      const value = property[bound];
      if (value === undefined) continue;
      if (typeof value !== "number" || !Number.isInteger(value) || value < 0) {
        fail(source, `${label}: "${bound}" must be a non-negative integer`);
      }
      if (bound === "minLength") minLength = value;
      else maxLength = value;
    }
  }

  // A string keyword applies only to string instances. For an enum, drop the
  // members the keywords reject - string keywords from string members, numeric
  // bounds from number members - and keep the keywords off the field: the enum
  // itself then encodes them, and a kept member of another type must not be
  // rejected by a keyword that only applied to one member.
  let values = enumValues?.values;
  if (type === "enum" && values !== undefined) {
    // The pattern was compiled above.
    const regex = pattern !== undefined ? new RegExp(pattern) : undefined;
    values = values.filter((value) => {
      // A value is settable when at least one member that stringifies to it
      // survives the keywords that apply to that member's type.
      if (enumValues!.numberMembers.has(value)) {
        const number = Number(value);
        if ((min === undefined || number >= min) && (max === undefined || number <= max)) {
          return true;
        }
      }
      if (enumValues!.booleanMembers.has(value)) return true;
      if (!enumValues!.stringMembers.has(value)) return false;
      if (minLength !== undefined && characterLength(value) < minLength) return false;
      if (maxLength !== undefined && characterLength(value) > maxLength) return false;
      return regex === undefined || regex.test(value);
    });
    if (values.length === 0) fail(source, `${label}: no enum member satisfies the keywords`);
    pattern = undefined;
    minLength = undefined;
    maxLength = undefined;
    min = undefined;
    max = undefined;
  }

  return {
    type,
    required,
    default: property.default === undefined || property.default === null
      ? undefined
      : defaultValue(property.default, source, label),
    values,
    secret,
    description,
    pattern,
    min,
    max,
    minLength,
    maxLength,
    integer,
  };
}

export function convertJsonSchema(raw: unknown, source: string): { name?: string; fields: Record<string, FieldSchema> } {
  if (!isRecord(raw)) fail(source, "expected a JSON Schema object");
  // Pointers are resolved against the original document, never a merged copy.
  const root = raw as Record<string, unknown>;
  const resolvedRoot = resolveRef(root, root, source, "root");
  if (!isRecord(resolvedRoot)) fail(source, "expected a JSON Schema object at the root");
  const data = resolvedRoot;
  const rootNames = typeNames(data.type);
  if (data.type !== undefined && rootNames === undefined) {
    fail(source, `"type" must be a string or an array of strings at the root`);
  }
  const rootTypes = (rootNames ?? ["object"]).filter((name) => name !== "null");
  if (rootTypes.length !== 1 || rootTypes[0] !== "object") {
    fail(source, `expected "type": "object" at the root`);
  }
  rejectUnsupported(data, source, "root");

  const propertiesRaw = data.properties;
  if (propertiesRaw !== undefined && !isRecord(propertiesRaw)) {
    fail(source, `"properties" must be an object`);
  }
  const properties = (propertiesRaw ?? {}) as Record<string, unknown>;

  let required: string[] = [];
  if (data.required !== undefined) {
    if (!Array.isArray(data.required) || data.required.some((item) => typeof item !== "string")) {
      fail(source, `"required" must be an array of strings`);
    }
    required = data.required as string[];
  }
  for (const key of required) {
    if (!Object.hasOwn(properties, key)) {
      fail(source, `"required" names "${key}", but it is not in "properties"`);
    }
  }

  // A Map keeps every property name, including "__proto__" and "constructor".
  const fields = new Map<string, FieldSchema>();
  for (const [key, value] of Object.entries(properties)) {
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) {
      fail(source, `invalid field name "${key}"`);
    }
    fields.set(key, convertProperty(key, value, required.includes(key), source, root));
  }

  return {
    name: typeof data.title === "string" ? data.title : undefined,
    fields: Object.fromEntries(fields),
  };
}
