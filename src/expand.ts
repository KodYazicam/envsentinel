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
  /** Keys whose expansion was cut by the depth limit, warned only if unresolved at the end. */
  cut: Set<string>;
  /** Depth-limit cuts so far; a resolution that saw one is not cached. */
  cuts: number;
  /** Keys resolved since the last drain, so their dependents can be scheduled. */
  fresh: string[];
  /**
   * Frontier key (where a walk hit the depth limit) -> keys to retry once it
   * resolves. Retrying every pending key on every pass made a long chain
   * quadratic: each pass extended the resolved suffix by one budget only.
   */
  waiting: Map<string, Set<string>>;
  /** The key the current top-level resolution started from. */
  root: string;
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
 * Record a depth-limit cut at `key` (the last key a walk reached): the root
 * being resolved can only finish once this key resolves, so it is retried
 * then instead of on every pass.
 */
function cutAt(state: State, key: string): void {
  state.cuts += 1;
  state.cut.add(key);
  const dependents = state.waiting.get(key) ?? new Set<string>();
  dependents.add(state.root);
  state.waiting.set(key, dependents);
}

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
  if (Object.hasOwn(state.values, name)) {
    // The budget is checked on the edge, before the memo: a cached value must
    // not bypass it, and the warning names the key being expanded.
    if (depth + 1 > state.maxDepth) {
      cutAt(state, current);
      return "";
    }
    return resolveKey(state, name, depth + 1);
  }
  return ownValue(state.fallback, name);
}

/** Expand one key, memoized so a shared reference is computed once. */
function resolveKey(state: State, key: string, depth: number): string {
  const cached = state.resolved.get(key);
  if (cached !== undefined) return cached;
  if (depth > state.maxDepth) {
    cutAt(state, key);
    return "";
  }
  state.stack.push(key);
  const cuts = state.cuts;
  const value = interpolate(state, ownValue(state.values, key) ?? "", key, depth);
  state.stack.pop();
  // A value cut by the depth limit is not the key's real value: caching it
  // would make a later, shallower resolution return the cut one, so the result
  // would depend on the order of the outer loop. It is retried instead.
  if (state.cuts === cuts) {
    state.resolved.set(key, value);
    state.fresh.push(key);
  }
  return value;
}

/** Expand the references in one value; `current` is the key that owns it. */
function interpolate(state: State, text: string, current: string, depth: number): string {
  if (depth > state.maxDepth) {
    // A default word is another expansion level, so `${A:-${B:-...}}` must hit
    // the same limit as a chain of references instead of the call stack.
    cutAt(state, current);
    return "";
  }
  // Output runs are collected in an array and joined once: a per-character
  // `out += char` on a multi-megabyte value is quadratic in V8 (repeated
  // cons-string flattening), while the scan itself is linear.
  const out: string[] = [];
  for (let i = 0; i < text.length; ) {
    const char = text[i];
    // A backslash escapes the next backslash or dollar sign, like in a shell
    // double-quoted word: `\\` is one backslash, `\$` a literal dollar. Pairing
    // them matches closingBrace, which also consumes an escaped character as a
    // pair, so `${M:-\\${B}}` expands B instead of reading the second `\` as an
    // escape for `$`.
    if (char === "\\" && (text[i + 1] === "\\" || text[i + 1] === "$")) {
      out.push(text[i + 1]);
      i += 2;
      continue;
    }
    if (char !== "$") {
      // Copy the whole plain run at once instead of one character at a time.
      let end = i + 1;
      while (
        end < text.length &&
        text[end] !== "$" &&
        !(text[end] === "\\" && (text[end + 1] === "\\" || text[end + 1] === "$"))
      ) {
        end += 1;
      }
      out.push(text.slice(i, end));
      i = end;
      continue;
    }
    const next = text[i + 1];
    if (next === "{") {
      const close = closingBrace(text, i + 1);
      if (close < 0) {
        // Unterminated: the rest cannot be a reference, keep it literal.
        out.push(text.slice(i));
        break;
      }
      const reference = parseReference(text.slice(i + 2, close));
      if (!reference) {
        out.push(text.slice(i, close + 1));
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
      out.push(value);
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
      out.push(value);
      i = end;
      continue;
    }
    out.push("$");
    i += 1;
  }
  return out.join("");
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
    cut: new Set(),
    cuts: 0,
    fresh: [],
    waiting: new Map(),
    root: "",
  };
  // Resolve from a canonical order, not the file order: a cycle truncates a
  // value that is then memoized, so starting from the first line of the file
  // would make the result depend on how the same assignments are ordered.
  const keys = Object.keys(values).sort();
  for (const key of keys) {
    state.root = key;
    resolveKey(state, key, 0);
  }
  // A key cut by the depth limit was not cached. Retry it when the key where
  // its walk stopped resolves, not on every pass: a chain longer than the
  // budget used to cost one pass per budget-sized step (quadratic). A key that
  // is genuinely too deep is never retried, exactly like a pass that made no
  // progress.
  const queue = keys.filter((key) => !state.resolved.has(key));
  const queued = new Set(queue);
  const schedule = (key: string): void => {
    if (state.resolved.has(key) || queued.has(key)) return;
    queued.add(key);
    queue.push(key);
  };
  const settle = (): void => {
    while (state.fresh.length > 0) {
      const resolved = state.fresh.pop() as string;
      for (const dependent of state.waiting.get(resolved) ?? []) schedule(dependent);
      state.waiting.delete(resolved);
    }
  };
  settle();
  while (queue.length > 0) {
    const key = queue.shift() as string;
    queued.delete(key);
    if (state.resolved.has(key)) continue;
    state.root = key;
    resolveKey(state, key, 0);
    settle();
  }
  // A cut is only worth a warning when the retries never resolved the key.
  for (const key of state.cut) {
    if (!state.resolved.has(key)) {
      warn(state, key, `expansion nested deeper than ${state.maxDepth} levels`);
    }
  }
  const env: Record<string, string> = {};
  for (const key of Object.keys(values)) setOwn(env, key, state.resolved.get(key) ?? "");
  return { env, issues: state.issues };
}
