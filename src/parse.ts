export interface EnvMap {
  [key: string]: string;
}

export interface EnvEntry {
  key: string;
  value: string;
  /** 1-based line of the assignment in the source (the first line of a multi-line value). */
  line?: number;
  /** Comment lines directly above the assignment, joined with spaces. */
  description?: string;
}

function isWhitespace(char: string): boolean {
  return char === " " || char === "\t" || char === "\n" || char === "\r" || char === "\f" || char === "\v";
}

const UNESCAPE: Record<string, string> = {
  n: "\n",
  r: "\r",
  t: "\t",
  '"': '"',
  "'": "'",
  "\\": "\\",
};

function unquote(value: string): string | undefined {
  const quote = value[0];
  if (quote !== '"' && quote !== "'") return undefined;
  if (quote === "'") {
    // Single-quoted values are literal in .env files: no escape processing.
    const end = value.indexOf("'", 1);
    return end < 0 ? undefined : value.slice(1, end);
  }
  // Runs are collected as slices instead of appending one character at a
  // time: V8 keeps a per-character `out += char` as a deep cons tree and
  // flattens it over and over, which turns a multi-megabyte value into
  // quadratic work even though the scan itself is linear.
  const parts: string[] = [];
  let start = 1;
  for (let i = 1; i < value.length; i += 1) {
    const char = value[i];
    if (char === '"') {
      parts.push(value.slice(start, i));
      return parts.join("");
    }
    if (char === "\\") {
      const next = value[i + 1];
      // A trailing backslash escapes nothing and the quote never closes:
      // the caller keeps the raw value.
      if (next === undefined) return undefined;
      // Only the escapes the parser knows are decoded. Anything else keeps
      // its backslash, so `"C:\Users\me"` stays a Windows path instead of
      // turning into `C:Usersme`.
      parts.push(value.slice(start, i), UNESCAPE[next] ?? `\\${next}`);
      i += 1;
      start = i + 1;
    }
  }
  // Unterminated quote: keep the raw value, as before.
  return undefined;
}

/**
 * Find the closing quote on a line. Each line is scanned from an unescaped
 * boundary: a trailing backslash escapes the inserted newline, not the first
 * character of the next line, so no escape state has to cross the call.
 */
function closeQuote(value: string, quote: string, from: number): number {
  if (quote === "'") return value.indexOf("'", from);
  let escaped = false;
  for (let i = from; i < value.length; i += 1) {
    const char = value[i];
    if (escaped) {
      escaped = false;
    } else if (char === "\\") {
      escaped = true;
    } else if (char === '"') {
      return i;
    }
  }
  return -1;
}

export function parseEnv(source: string): EnvMap {
  // Object.fromEntries defines own properties, so a key named "__proto__" is
  // stored like any other instead of changing the object's prototype. A later
  // assignment for the same key wins, exactly as before.
  return Object.fromEntries(parseEnvEntries(source).map((entry) => [entry.key, entry.value]));
}

/**
 * Own-property read. A plain `record[key]` also returns members inherited from
 * Object.prototype, so a key named "constructor" or "toString" that is not
 * actually present would look assigned.
 */
export function ownValue<T>(record: Record<string, T>, key: string): T | undefined {
  return Object.hasOwn(record, key) ? record[key] : undefined;
}

/** Define an own data property, so a key named "__proto__" stays a key. */
export function setOwn<T>(record: Record<string, T>, key: string, value: T): void {
  Object.defineProperty(record, key, { value, enumerable: true, configurable: true, writable: true });
}

export interface EnvLineIssue {
  /** 1-based line in the source. */
  line: number;
  /** What is wrong with the line. Never the line content: it can hold a secret. */
  reason: string;
}

export interface EnvDocument {
  entries: EnvEntry[];
  /** Lines that are neither blank, a comment, nor a readable assignment. */
  skipped: EnvLineIssue[];
}

/**
 * Parse the whole document: the assignments plus the lines that were silently
 * unreadable before (a typo such as `KEY: value` used to disappear without a
 * word). The line content is never reported - a malformed line can contain a
 * secret - only its number and a reason.
 */
export function parseEnvDocument(source: string): EnvDocument {
  const entries: EnvEntry[] = [];
  const skipped: EnvLineIssue[] = [];
  const comments: string[] = [];
  // A UTF-8 BOM (a Windows editor saves one) is not part of the first key.
  // Every caller gets this, including diff, MCP, and init.
  const text = source.charCodeAt(0) === 0xfeff ? source.slice(1) : source;
  // LF, CRLF, or a lone CR (classic Mac): all three are line separators. A
  // quoted value that spans lines is rejoined with "\n" below, so the
  // separator spelling inside a multi-line value has always been normalised.
  const lines = text.split(/\r\n|\n|\r/);
  for (let i = 0; i < lines.length; i += 1) {
    // Only the start is trimmed: the end of a line can be inside an open quote,
    // and the spaces before the newline are part of that value.
    const line = lines[i].trimStart();
    if (!line) {
      comments.length = 0;
      continue;
    }
    if (line.startsWith("#")) {
      const text = line.slice(1).trim();
      if (text) comments.push(text);
      continue;
    }
    const cleaned = /^export\s/.test(line) ? line.slice(6).trimStart() : line;
    const eq = cleaned.indexOf("=");
    if (eq < 0) {
      skipped.push({ line: i + 1, reason: 'not an assignment (no "=")' });
      comments.length = 0;
      continue;
    }
    if (eq === 0) {
      skipped.push({ line: i + 1, reason: 'missing variable name before "="' });
      comments.length = 0;
      continue;
    }
    const key = cleaned.slice(0, eq).trim();
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) {
      skipped.push({ line: i + 1, reason: "invalid variable name" });
      comments.length = 0;
      continue;
    }
    // Continuation lines of a multi-line value advance `i`; remember where
    // the assignment starts.
    const startLine = i + 1;
    const rawValue = cleaned.slice(eq + 1);
    // The start is always trimmed (the separator may be followed by spaces),
    // but the end only for an unquoted value: trailing whitespace before a
    // newline is inside a multi-line quoted value, and for a closed quote the
    // text after it is irrelevant anyway.
    const start = rawValue.trimStart();
    let value = start[0] === '"' || start[0] === "'" ? start : start.trimEnd();
    if (value[0] === '"' || value[0] === "'") {
      const quote = value[0];
      // Consume continuation lines until the quote closes. The newline stays
      // in the value, and lines inside the quotes are never parsed as entries.
      // Each line is scanned once with the carried escape state, so the whole
      // parse stays linear even for a huge unterminated value.
      const parts = [value];
      let closed = closeQuote(value, quote, 1);
      while (closed < 0 && i + 1 < lines.length) {
        i += 1;
        parts.push(lines[i]);
        closed = closeQuote(lines[i], quote, 0);
      }
      value = parts.join("\n");
      const parsed = unquote(value);
      if (parsed !== undefined) value = parsed;
    } else if (rawValue.length > 0 && isWhitespace(rawValue[0]) && value.startsWith("#")) {
      // `KEY= # comment` is an empty value, while `KEY=#value` keeps the hash.
      value = "";
    } else {
      let comment = -1;
      for (let i = 1; i < value.length; i += 1) {
        if (value[i] === "#" && isWhitespace(value[i - 1])) {
          comment = i - 1;
          break;
        }
      }
      if (comment >= 0) value = value.slice(0, comment).trim();
    }
    entries.push({
      key,
      value,
      line: startLine,
      ...(comments.length > 0 ? { description: comments.join(" ") } : {}),
    });
    comments.length = 0;
  }
  return { entries, skipped };
}

/**
 * Parse assignments in order, keeping the comment block that precedes each key.
 * The value rules are the ones `parseEnv` has always used; `parseEnvDocument`
 * additionally reports the lines that could not be read.
 */
export function parseEnvEntries(source: string): EnvEntry[] {
  return parseEnvDocument(source).entries;
}

/**
 * Keys assigned more than once, in first-seen order. The count includes every
 * assignment; parsing keeps the last value.
 */
export function duplicateKeys(entries: EnvEntry[]): Array<{ key: string; count: number }> {
  const counts = new Map<string, number>();
  for (const entry of entries) counts.set(entry.key, (counts.get(entry.key) ?? 0) + 1);
  return [...counts]
    .filter(([, count]) => count > 1)
    .map(([key, count]) => ({ key, count }));
}

/**
 * Render a value for a `.env` assignment. Values that need quoting are wrapped
 * in double quotes and escaped with the same rules `parseEnv` understands, so
 * generated files round-trip and cannot gain an extra assignment.
 */
export function formatEnvValue(value: string): string {
  if (!/[\s#"']/.test(value)) return value;
  const escaped = value
    .replaceAll("\\", "\\\\")
    .replaceAll('"', '\\"')
    .replaceAll("\n", "\\n")
    .replaceAll("\r", "\\r")
    .replaceAll("\t", "\\t");
  return `"${escaped}"`;
}

/**
 * Length in characters (Unicode code points), not UTF-16 code units: an emoji
 * or any other astral character counts once, which is what `minLength` /
 * `maxLength` mean (JSON Schema defines a string's length the same way).
 * `value.length` would count a surrogate pair twice.
 */
export function characterLength(value: string): number {
  let length = 0;
  // A string iterator yields code points, so a surrogate pair is one step.
  for (const _char of value) length += 1;
  return length;
}

/**
 * Whether every surrogate in `value` is paired. A lone one cannot be encoded
 * as UTF-8: writing it produces U+FFFD, so generated content carrying one
 * would not match the schema (or its own --check output) after a round trip.
 */
export function isWellFormedString(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = value.charCodeAt(i + 1);
      if (!(next >= 0xdc00 && next <= 0xdfff)) return false;
      i += 1;
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      return false;
    }
  }
  return true;
}

/**
 * Replace every unpaired surrogate with U+FFFD, the character a UTF-8 write
 * produces. Used for text that is only a comment, where the value has to match
 * the file rather than be rejected.
 */
export function toWellFormedString(value: string): string {
  return value.replace(
    /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g,
    "\uFFFD",
  );
}

export function stringifyEnv(map: EnvMap): string {
  return Object.entries(map)
    .map(([k, v]) => {
      if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(k)) {
        throw new Error(`invalid environment variable name: ${JSON.stringify(k)}`);
      }
      // formatEnvValue escapes newlines, so a value can never inject a second
      // assignment and still round-trips through parseEnv.
      return `${k}=${formatEnvValue(v)}`;
    })
    .join("\n");
}
