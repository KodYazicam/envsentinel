import { ownValue, setOwn } from "./parse.js";

/**
 * Reference expansion for env values, the part `dotenv-expand` and a shell
 * do: `$NAME` / `${NAME}`, with `${NAME:-default}` and `${NAME-default}`.
 * Opt-in (`check --expand`): envsentinel does not load dotenv, so the default
 * stays "validate the file exactly as written".
 *
 * Diagnostics never carry a value: an issue names the key being expanded and,
 * at most, the referenced variable name.
 */

export interface ExpandOptions {
  /**
   * Values consulted for a name the env file does not assign - in the CLI,
   * process.env unless --strict-file. A name assigned in the file wins.
   */
  fallback?: Record<string, string | undefined>;
  /** Maximum nested expansions per key. Default 10. */
  maxDepth?: number;
}

export interface ExpandIssue {
  key: string;
  message: string;
  severity: "warning";
}

export interface ExpandResult {
  /** Expanded values, same keys as the input (including "__proto__"). */
  env: Record<string, string>;
  issues: ExpandIssue[];
}

const DEFAULT_MAX_DEPTH = 10;

interface State {
  values: Record<string, string>;
  fallback: Record<string, string | undefined>;
  maxDepth: number;
  resolved: Map<string, string>;
  /** Keys currently being expanded, outermost first. */
  stack: string[];
  issues: ExpandIssue[];
  /** `${key}\0${message}`: one issue per key and reason, however often it repeats. */
  seen: Set<string>;
}

function isNameStart(char: string | undefined): boolean {
  return char !== undefined && /[A-Za-z_]/.test(char);
}

function isNamePart(char: string | undefined): boolean {
  return char !== undefined && /[A-Za-z0-9_]/.test(char);
}

function warn(state: State, key: string, message: string): void {
  const id = `${key}\u0000${message}`;
  if (state.seen.has(id)) return;
  state.seen.add(id);
  state.issues.push({ key, message, severity: "warning" });
}

/**
 * Index of the `}` that closes the `${` whose `{` is at `open`, or -1. Nested
 * `${...}` (a default word can reference another key) count; an escaped
 * character neither opens nor closes, so `\${` is the literal text `$` + `{`
 * and its `{` does not need a `}` of its own.
 */
function closingBrace(text: string, open: number): number {
  let depth = 1;
  for (let i = open + 1; i < text.length; i += 1) {
    const char = text[i];
    if (char === "\\") {
      i += 1;
      continue;
    }
    if (char === "$" && text[i + 1] === "{") {
      depth += 1;
      i += 1;
      continue;
    }
    if (char === "}") {
      depth -= 1;
      if (depth === 0) return i;
    }
  }
  return -1;
}

interface Reference {
  name: string;
  op?: ":-" | "-";
  /** Default word, expanded only when the reference is unset. */
  word?: string;
}

function parseReference(inner: string): Reference | undefined {
  const match = /^([A-Za-z_][A-Za-z0-9_]*)(?:(:-|-)([\s\S]*))?$/.exec(inner);
  if (!match) return undefined;
  return {
    name: match[1],
    ...(match[2] !== undefined ? { op: match[2] as ":-" | "-", word: match[3] ?? "" } : {}),
  };
}

/**
 * A reference that already produced a warning (a cycle): the caller must not
 * report it again as an undefined variable.
 */
const UNRESOLVED = Symbol("unresolved");

type Lookup = string | undefined | typeof UNRESOLVED;

/**
 * Resolve one name. A reference to the key being expanded reads the fallback
 * (and the default), never its own assignment: `PORT=${PORT:-3000}` is the
 * common idiom for "keep the inherited value, otherwise 3000", not a cycle.
 */
function lookup(state: State, name: string, current: string, depth: number): Lookup {
  if (name === current) return ownValue(state.fallback, name);
  if (state.stack.includes(name)) {
    warn(state, current, `circular reference (${name})`);
    return UNRESOLVED;
  }
  if (Object.hasOwn(state.values, name)) return resolveKey(state, name, depth + 1);
  return ownValue(state.fallback, name);
}

/** Expand one key, memoized so a shared reference is computed once. */
function resolveKey(state: State, key: string, depth: number): string {
  const cached = state.resolved.get(key);
  if (cached !== undefined) return cached;
  if (depth > state.maxDepth) {
    // Cache the cut value so a key first reached too deep keeps the same
    // value when the outer loop reaches it directly: the limit is a guard,
    // not an order-dependent second semantics.
    warn(state, key, `expansion nested deeper than ${state.maxDepth} levels`);
    state.resolved.set(key, "");
    return "";
  }
  state.stack.push(key);
  const value = interpolate(state, ownValue(state.values, key) ?? "", key, depth);
  state.stack.pop();
  state.resolved.set(key, value);
  return value;
}

/** Expand the references in one value; `current` is the key that owns it. */
function interpolate(state: State, text: string, current: string, depth: number): string {
  if (depth > state.maxDepth) {
    // A default word is another expansion level, so `${A:-${B:-...}}` must hit
    // the same limit as a chain of references instead of the call stack.
    warn(state, current, `expansion nested deeper than ${state.maxDepth} levels`);
    return "";
  }
  let out = "";
  for (let i = 0; i < text.length; ) {
    const char = text[i];
    // A backslash before the dollar sign keeps it literal, like a shell.
    if (char === "\\" && text[i + 1] === "$") {
      out += "$";
      i += 2;
      continue;
    }
    if (char !== "$") {
      out += char;
      i += 1;
      continue;
    }
    const next = text[i + 1];
    if (next === "{") {
      const close = closingBrace(text, i + 1);
      if (close < 0) {
        // Unterminated: the rest cannot be a reference, keep it literal.
        out += text.slice(i);
        break;
      }
      const reference = parseReference(text.slice(i + 2, close));
      if (!reference) {
        out += text.slice(i, close + 1);
        i = close + 1;
        continue;
      }
      let value: Lookup = lookup(state, reference.name, current, depth);
      if (reference.op !== undefined) {
        const missing = value === undefined || value === UNRESOLVED;
        const unset = reference.op === ":-" ? missing || value === "" : missing;
        if (unset) value = interpolate(state, reference.word ?? "", current, depth + 1);
      }
      if (value === UNRESOLVED) value = "";
      else if (value === undefined) {
        warn(state, current, `undefined variable (${reference.name})`);
        value = "";
      }
      out += value;
      i = close + 1;
      continue;
    }
    if (isNameStart(next)) {
      let end = i + 1;
      while (isNamePart(text[end])) end += 1;
      const name = text.slice(i + 1, end);
      let value: Lookup = lookup(state, name, current, depth);
      if (value === UNRESOLVED) value = "";
      else if (value === undefined) {
        warn(state, current, `undefined variable (${name})`);
        value = "";
      }
      out += value;
      i = end;
      continue;
    }
    out += "$";
    i += 1;
  }
  return out;
}

/**
 * Expand `$NAME` / `${NAME}` references in every value of `values`.
 *
 * `${NAME:-word}` uses `word` when NAME is unset or empty, `${NAME-word}` only
 * when it is unset; the word itself is expanded. A name assigned in `values`
 * wins over `options.fallback` (process.env in the CLI), the last assignment
 * of a key wins, and a reference to the key being expanded reads the fallback.
 * Undefined, circular, or too deeply nested references expand to empty and
 * produce a warning; no value ever appears in an issue.
 */
export function expandEnv(
  values: Record<string, string>,
  options: ExpandOptions = {},
): ExpandResult {
  const requested = options.maxDepth;
  const maxDepth =
    requested !== undefined && Number.isInteger(requested) && requested >= 0
      ? requested
      : DEFAULT_MAX_DEPTH;
  const state: State = {
    values,
    fallback: options.fallback ?? {},
    maxDepth,
    resolved: new Map(),
    stack: [],
    issues: [],
    seen: new Set(),
  };
  for (const key of Object.keys(values)) resolveKey(state, key, 0);
  const env: Record<string, string> = {};
  for (const key of Object.keys(values)) setOwn(env, key, state.resolved.get(key) ?? "");
  return { env, issues: state.issues };
}
