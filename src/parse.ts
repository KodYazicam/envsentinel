export interface EnvMap {
  [key: string]: string;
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
  let out = "";
  for (let i = 1; i < value.length; i += 1) {
    const char = value[i];
    if (char === '"') return out;
    if (char === "\\") {
      const next = value[i + 1];
      if (next === undefined) {
        out += "\\";
        break;
      }
      out += UNESCAPE[next] ?? next;
      i += 1;
      continue;
    }
    out += char;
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
  const out: EnvMap = {};
  const lines = source.split(/\r?\n/);
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i].trim();
    if (!line || line.startsWith("#")) continue;
    const cleaned = line.startsWith("export ") ? line.slice(7).trim() : line;
    const eq = cleaned.indexOf("=");
    if (eq <= 0) continue;
    const key = cleaned.slice(0, eq).trim();
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) continue;
    const rawValue = cleaned.slice(eq + 1);
    let value = rawValue.trim();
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
    out[key] = value;
  }
  return out;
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

export function stringifyEnv(map: EnvMap): string {
  return Object.entries(map)
    .map(([k, v]) => {
      if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(k)) {
        throw new Error(`invalid environment variable name: ${JSON.stringify(k)}`);
      }
      // The parser is line-oriented. A literal newline would inject a second
      // assignment into the generated .env rather than round-trip as data.
      if (/[\r\n]/.test(v)) {
        throw new Error(`environment variable ${k} contains a newline`);
      }
      return `${k}=${formatEnvValue(v)}`;
    })
    .join("\n");
}
