import { characterLength } from "./parse.js";

/**
 * A tiny, bounded regex sampler.
 *
 * `example` has to write a placeholder that the schema will accept, but a
 * field can be constrained by a `pattern` that no fixed placeholder can
 * satisfy (`^[A-Z]{3}$`). This module parses the common regular-expression
 * syntax and generates a handful of matching strings, so the caller can pick
 * one that also fits the length bounds and the field type.
 *
 * It is deliberately not a regex engine and not a general-purpose generator:
 * lookarounds, backreferences, and unicode property escapes are unsupported
 * (an empty list is returned), generation is capped, and every sample is
 * verified with the real RegExp before it is returned.
 *
 * Length accounting is in characters (code points), the same unit the
 * caller's minLength/maxLength use: an astral character in a class or a
 * literal must count once, or a sample is dropped or accepted one off.
 */

interface EmptyNode {
  kind: "empty";
}

interface CharsNode {
  kind: "chars";
  chars: string[];
}

interface SequenceNode {
  kind: "seq";
  nodes: RegexNode[];
}

interface AlternationNode {
  kind: "alt";
  options: RegexNode[];
}

interface RepeatNode {
  kind: "repeat";
  node: RegexNode;
  min: number;
  max: number | undefined;
}

type RegexNode = EmptyNode | CharsNode | SequenceNode | AlternationNode | RepeatNode;

const EMPTY: EmptyNode = { kind: "empty" };

const DIGITS = ["0", "1", "9"];
const WORD = ["a", "z", "A", "Z", "0", "9", "_"];
const NON_DIGITS = ["a", "x", "_"];
const NON_WORD = ["-", ".", " "];
const WHITESPACE = [" "];
const NON_WHITESPACE = ["x", "a", "0"];
const ANY_CHAR = ["x", "a", "0", "_", "-"];

/** Hard cap on one generated sample; a schema cannot ask for an unbounded blob. */
const MAX_SAMPLE_LENGTH = 4096;

class UnsupportedPattern extends Error {}

function charNode(char: string): CharsNode {
  return { kind: "chars", chars: [char] };
}

/** One representative character for an escape inside a character class. */
function classEscape(char: string): string {
  switch (char) {
    case "d":
      return "0";
    case "D":
      return "a";
    case "w":
      return "a";
    case "W":
      return "-";
    case "s":
      return " ";
    case "S":
      return "x";
    case "n":
      return "\n";
    case "r":
      return "\r";
    case "t":
      return "\t";
    case "f":
      return "\f";
    case "v":
      return "\v";
    case "0":
      return "\0";
    default:
      return char;
  }
}

class Parser {
  private pos = 0;

  constructor(private readonly source: string) {}

  parse(): RegexNode {
    const node = this.alternation();
    if (this.pos !== this.source.length) throw new UnsupportedPattern();
    return node;
  }

  private peek(): string | undefined {
    return this.source[this.pos];
  }

  private alternation(): RegexNode {
    const options = [this.sequence()];
    while (this.peek() === "|") {
      this.pos += 1;
      options.push(this.sequence());
    }
    return options.length === 1 ? options[0] : { kind: "alt", options };
  }

  private sequence(): RegexNode {
    const nodes: RegexNode[] = [];
    while (this.pos < this.source.length && this.peek() !== "|" && this.peek() !== ")") {
      nodes.push(this.term());
    }
    if (nodes.length === 0) return EMPTY;
    return nodes.length === 1 ? nodes[0] : { kind: "seq", nodes };
  }

  private term(): RegexNode {
    return this.quantifier(this.atom());
  }

  private atom(): RegexNode {
    const char = this.peek();
    if (char === undefined) throw new UnsupportedPattern();
    if (char === "(") return this.group();
    if (char === "[") return this.charClass();
    if (char === ".") {
      this.pos += 1;
      return { kind: "chars", chars: ANY_CHAR };
    }
    if (char === "^" || char === "$") {
      this.pos += 1;
      return EMPTY;
    }
    if (char === "\\") return this.escape();
    if (char === "*" || char === "+" || char === "?") throw new UnsupportedPattern();
    if (char === ")") throw new UnsupportedPattern();
    return charNode(this.literal());
  }

  /**
   * The next literal as a whole code point. Reading one UTF-16 code unit at a
   * time would split an astral character into two lone surrogates, and a
   * sample containing one cannot survive being written as UTF-8.
   */
  private literal(): string {
    const code = this.source.codePointAt(this.pos);
    if (code === undefined) throw new UnsupportedPattern();
    const char = String.fromCodePoint(code);
    this.pos += char.length;
    return char;
  }

  private group(): RegexNode {
    this.pos += 1; // (
    if (this.peek() === "?") {
      this.pos += 1;
      const next = this.peek();
      if (next === ":") {
        this.pos += 1;
      } else if (next === "=" || next === "!") {
        // Lookahead: the generated text would not be guaranteed to match.
        throw new UnsupportedPattern();
      } else if (next === "<") {
        this.pos += 1;
        const after = this.peek();
        if (after === "=" || after === "!") throw new UnsupportedPattern();
        const end = this.source.indexOf(">", this.pos);
        if (end < 0) throw new UnsupportedPattern();
        this.pos = end + 1;
      } else {
        // Inline modifiers, either `(?i)` or `(?i:...)`.
        const match = /^[ims-]+(?::|\))/.exec(this.source.slice(this.pos));
        if (!match) throw new UnsupportedPattern();
        this.pos += match[0].length;
        if (match[0].endsWith(")")) return EMPTY;
      }
    }
    const inner = this.alternation();
    if (this.peek() !== ")") throw new UnsupportedPattern();
    this.pos += 1;
    return inner;
  }

  private escape(): RegexNode {
    this.pos += 1; // backslash
    const char = this.peek();
    if (char === undefined) throw new UnsupportedPattern();
    this.pos += 1;
    switch (char) {
      case "d":
        return { kind: "chars", chars: DIGITS };
      case "D":
        return { kind: "chars", chars: NON_DIGITS };
      case "w":
        return { kind: "chars", chars: WORD };
      case "W":
        return { kind: "chars", chars: NON_WORD };
      case "s":
        return { kind: "chars", chars: WHITESPACE };
      case "S":
        return { kind: "chars", chars: NON_WHITESPACE };
      case "n":
        return charNode("\n");
      case "r":
        return charNode("\r");
      case "t":
        return charNode("\t");
      case "f":
        return charNode("\f");
      case "v":
        return charNode("\v");
      case "0":
        return charNode("\0");
      case "b":
      case "B":
        return EMPTY;
      case "x": {
        const hex = this.source.slice(this.pos, this.pos + 2);
        if (!/^[0-9a-fA-F]{2}$/.test(hex)) throw new UnsupportedPattern();
        this.pos += 2;
        return charNode(String.fromCharCode(Number.parseInt(hex, 16)));
      }
      case "u": {
        // The `u` flag is never set on envsentinel patterns, so `\u{...}` is
        // not a code point escape here; sampling it as one would be wrong.
        if (this.peek() === "{") throw new UnsupportedPattern();
        const hex = this.source.slice(this.pos, this.pos + 4);
        if (!/^[0-9a-fA-F]{4}$/.test(hex)) throw new UnsupportedPattern();
        this.pos += 4;
        return charNode(String.fromCharCode(Number.parseInt(hex, 16)));
      }
      case "c": {
        const letter = this.peek();
        if (!letter || !/[A-Za-z]/.test(letter)) throw new UnsupportedPattern();
        this.pos += 1;
        return charNode(String.fromCharCode(letter.toUpperCase().charCodeAt(0) - 64));
      }
      default:
        // Backreferences and unicode property escapes cannot be sampled.
        if (/[1-9]/.test(char) || char === "k" || char === "p" || char === "P") {
          throw new UnsupportedPattern();
        }
        return charNode(char);
    }
  }

  private charClass(): RegexNode {
    if (this.source.startsWith("[^]", this.pos)) {
      this.pos += 3;
      return { kind: "chars", chars: ANY_CHAR };
    }
    const start = this.pos;
    this.pos += 1; // [
    let negated = false;
    if (this.peek() === "^") {
      negated = true;
      this.pos += 1;
    }
    const singles: string[] = [];
    const ranges: Array<[string, string]> = [];
    let first = true;
    while (this.pos < this.source.length && (this.peek() !== "]" || first)) {
      first = false;
      const start = this.classChar();
      if (this.peek() === "-" && this.pos + 1 < this.source.length && this.source[this.pos + 1] !== "]") {
        this.pos += 1;
        ranges.push([start, this.classChar()]);
      } else {
        singles.push(start);
      }
    }
    if (this.peek() !== "]") throw new UnsupportedPattern();
    this.pos += 1;

    if (!negated) {
      const chars = new Set<string>(singles);
      for (const [from, to] of ranges) {
        const low = from.codePointAt(0) ?? 0;
        const high = to.codePointAt(0) ?? 0;
        if (high < low) throw new UnsupportedPattern();
        chars.add(from);
        chars.add(to);
        for (const probe of ["a", "z", "A", "Z", "0", "9", "_", "-", ".", " "]) {
          const code = probe.codePointAt(0) ?? 0;
          if (code >= low && code <= high) chars.add(probe);
        }
        if (high - low <= 10) {
          for (let code = low; code <= high; code += 1) chars.add(String.fromCodePoint(code));
        }
      }
      return { kind: "chars", chars: [...chars].slice(0, 8) };
    }

    const member = (char: string): boolean => {
      const code = char.codePointAt(0) ?? 0;
      if (singles.some((single) => single.codePointAt(0) === code)) return true;
      return ranges.some(
        ([from, to]) => code >= (from.codePointAt(0) ?? 0) && code <= (to.codePointAt(0) ?? 0),
      );
    };
    // `member` only knows one representative per class escape (`\w` is "a"),
    // so it keeps characters the real class rejects and can hide the ones it
    // accepts. Ask the real class RegExp when it compiles.
    let accepts = (char: string): boolean => !member(char);
    try {
      const real = new RegExp(this.source.slice(start, this.pos));
      accepts = (char) => real.test(char);
    } catch {
      // Keep the structural guess for a class RegExp cannot compile.
    }
    const universe = ["a", "z", "A", "Z", "0", "9", "_", "-", ".", " ", "x", "1", ":", "/", "!", "@", "#"];
    return { kind: "chars", chars: universe.filter(accepts).slice(0, 8) };
  }

  private classChar(): string {
    const char = this.peek();
    if (char === undefined) throw new UnsupportedPattern();
    if (char !== "\\") return this.literal();
    this.pos += 1;
    const escaped = this.peek();
    if (escaped === undefined) throw new UnsupportedPattern();
    this.pos += 1;
    if (escaped === "x") {
      const hex = this.source.slice(this.pos, this.pos + 2);
      if (!/^[0-9a-fA-F]{2}$/.test(hex)) throw new UnsupportedPattern();
      this.pos += 2;
      return String.fromCharCode(Number.parseInt(hex, 16));
    }
    if (escaped === "u") {
      const hex = this.source.slice(this.pos, this.pos + 4);
      if (!/^[0-9a-fA-F]{4}$/.test(hex)) throw new UnsupportedPattern();
      this.pos += 4;
      return String.fromCharCode(Number.parseInt(hex, 16));
    }
    return classEscape(escaped);
  }

  private quantifier(atom: RegexNode): RegexNode {
    const char = this.peek();
    let min: number;
    let max: number | undefined;
    if (char === "*") {
      min = 0;
      this.pos += 1;
    } else if (char === "+") {
      min = 1;
      this.pos += 1;
    } else if (char === "?") {
      min = 0;
      max = 1;
      this.pos += 1;
    } else if (char === "{") {
      const match = /^\{(\d+)(?:,(\d*))?\}/.exec(this.source.slice(this.pos));
      // A `{` that is not a quantifier is a literal, handled by the next atom.
      if (!match) return atom;
      min = Number(match[1]);
      max = match[2] === undefined ? min : match[2] === "" ? undefined : Number(match[2]);
      if (
        !Number.isSafeInteger(min) ||
        (max !== undefined && (!Number.isSafeInteger(max) || max < min))
      ) {
        throw new UnsupportedPattern();
      }
      this.pos += match[0].length;
    } else {
      return atom;
    }
    // Lazy (`+?`) and possessive (`++`) markers do not change the language.
    if (this.peek() === "?" || this.peek() === "+") this.pos += 1;
    return { kind: "repeat", node: atom, min, max };
  }
}

function minLength(node: RegexNode): number {
  switch (node.kind) {
    case "empty":
      return 0;
    case "chars":
      return 1;
    case "seq":
      return node.nodes.reduce((sum, child) => sum + minLength(child), 0);
    case "alt":
      return Math.min(...node.options.map(minLength));
    case "repeat":
      return node.min * minLength(node.node);
  }
}

interface GenerateOptions {
  minLength: number;
  maxLength: number;
  limit: number;
}

function addUnique(target: string[], value: string, options: GenerateOptions): void {
  if (characterLength(value) > options.maxLength) return;
  if (!target.includes(value)) target.push(value);
}

/**
 * Whether the string has no unpaired surrogate, i.e. it survives a UTF-8
 * round-trip unchanged. A sample that does not would be written as U+FFFD and
 * could never match its own pattern again, so it is not a usable sample even
 * when the real RegExp (which works on code units) accepts it.
 */
function isWellFormed(value: string): boolean {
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
 * A generated sample shorter than the caller's minimum, plus padded variants.
 * The generator only produces strings that match the whole parsed structure,
 * but the real pattern is often unanchored: `^https?://` accepts any longer
 * text with that prefix and `abc$` any text ending in it. Padding on either
 * side is only a guess - the caller verifies every candidate with the real
 * RegExp - so it can widen a satisfiable pattern without ever returning a
 * sample the pattern rejects.
 */
function paddedSamples(value: string, minLength: number): string[] {
  const length = characterLength(value);
  if (length >= minLength) return [value];
  const needed = minLength - length;
  // The last code point, not the last code unit: padding with half of an
  // astral character would produce a lone surrogate.
  const last = [...value].at(-1) ?? "";
  // `x` is the neutral filler; the last character is tried next because a
  // class-restricted tail (`[0-9]+`) is usually extended by itself.
  const paddings = ["x", last, "0", "a", " "].filter((pad) => pad !== "");
  const candidates = new Set<string>([value]);
  for (const pad of paddings) {
    const filler = pad.repeat(needed);
    candidates.add(value + filler);
    candidates.add(filler + value);
  }
  return [...candidates];
}

function generateSequence(nodes: RegexNode[], options: GenerateOptions): string[] {
  // The shortest text the nodes after i can produce. A node is generated
  // against what is left once that suffix has its minimum, so the repeats in a
  // sequence share one length budget: `[a-z]+-[0-9]+` at length 200 cannot give
  // both repeats 200 characters and then discard the 401-character result.
  const suffixMin: number[] = new Array(nodes.length + 1).fill(0);
  for (let i = nodes.length - 1; i >= 0; i -= 1) {
    suffixMin[i] = suffixMin[i + 1] + minLength(nodes[i]);
  }
  let results = [""];
  for (let i = 0; i < nodes.length; i += 1) {
    const next: string[] = [];
    // Prefixes that leave the same budget share one generation.
    const cache = new Map<string, string[]>();
    for (const prefix of results) {
      const prefixLength = characterLength(prefix);
      const remainingMin = Math.max(0, options.minLength - prefixLength - suffixMin[i + 1]);
      const remainingMax = options.maxLength - prefixLength - suffixMin[i + 1];
      if (remainingMax < 0) continue;
      const id = `${remainingMin}:${remainingMax}`;
      let parts = cache.get(id);
      if (parts === undefined) {
        parts = generate(nodes[i], { ...options, minLength: remainingMin, maxLength: remainingMax });
        cache.set(id, parts);
      }
      for (const part of parts) {
        addUnique(next, prefix + part, options);
        if (next.length >= options.limit) break;
      }
      if (next.length >= options.limit) break;
    }
    results = next;
    if (results.length === 0) break;
  }
  return results;
}

function repeatCounts(node: RepeatNode, options: GenerateOptions): number[] {
  const childMin = minLength(node.node);
  const counts = new Set<number>();
  // The repeat budget is the caller's length budget, not a fixed number: any
  // candidate longer than maxLength is discarded anyway, while a fixed 64
  // made a satisfiable pattern (`^[a-f0-9]{70,}$`) impossible to sample.
  const cap = Math.max(1, options.maxLength);
  counts.add(Math.min(node.min, cap));
  if (node.max !== undefined) {
    counts.add(Math.min(node.max, cap));
    counts.add(Math.min(node.max, node.min + 1));
    counts.add(Math.min(node.max, node.min + 2));
  } else {
    for (const count of [
      node.min + 1,
      node.min + 2,
      2,
      3,
      4,
      5,
      10,
      20,
      options.minLength,
      childMin > 0 ? Math.ceil(options.minLength / childMin) : 0,
    ]) {
      if (count >= node.min) counts.add(Math.min(count, cap));
    }
  }
  if (options.minLength > 0 && childMin > 0) {
    counts.add(Math.min(cap, Math.max(node.min, Math.ceil(options.minLength / childMin))));
  }
  return [...counts]
    .filter((count) => count >= node.min && (node.max === undefined || count <= node.max))
    .sort((a, b) => a - b)
    .slice(0, 12);
}

function generate(node: RegexNode, options: GenerateOptions): string[] {
  switch (node.kind) {
    case "empty":
      return [""];
    case "chars":
      return node.chars;
    case "alt": {
      const results: string[] = [];
      for (let index = 0; index < node.options.length; index += 1) {
        // Every alternative gets a share of the remaining budget. Generating
        // each option with the whole limit lets the first one fill it with
        // samples the real pattern rejects (a branch that only matches under
        // different anchors, a boundary next to no word character), hiding a
        // later alternative that does match. The last option gets whatever
        // the earlier ones left.
        const share = Math.max(
          1,
          Math.ceil((options.limit - results.length) / (node.options.length - index)),
        );
        for (const value of generate(node.options[index], { ...options, limit: share })) {
          addUnique(results, value, options);
        }
      }
      return results.length > options.limit ? results.slice(0, options.limit) : results;
    }
    case "seq":
      return generateSequence(node.nodes, options);
    case "repeat": {
      const results: string[] = [];
      const counts = repeatCounts(node, options);
      // Zero repetitions match no matter what the child is: the child may
      // itself have no sample that fits the budget (`(?:a{10})?`).
      if (counts.includes(0)) addUnique(results, "", options);
      const parts = generate(node.node, options).sort((a, b) => characterLength(a) - characterLength(b));
      // Every count gets a share of the limit. Letting the first (shortest)
      // count fill it alone hides a longer repetition that is the only way to
      // reach minLength: `^(?:\w\w-\w){1,2}$` at length 16 needs the two-repeat
      // child, but the one-repeat samples are already `limit` long.
      const quota = Math.max(1, Math.floor(options.limit / Math.max(1, counts.length)));
      for (const count of counts) {
        if (count === 0) continue;
        // For this count, a child of about minLength / count characters is
        // what reaches the caller's minimum: take the closest parts first
        // instead of only the shortest ones.
        const ideal = options.minLength > 0 ? Math.ceil(options.minLength / count) : 0;
        const ordered =
          parts.length < 2
            ? parts
            : [...parts].sort(
                (a, b) => Math.abs(characterLength(a) - ideal) - Math.abs(characterLength(b) - ideal),
              );
        let added = 0;
        for (const part of ordered) {
          if (characterLength(part) * count > options.maxLength) continue;
          const before = results.length;
          addUnique(results, part.repeat(count), options);
          if (results.length === before) continue;
          added += 1;
          if (added >= quota) break;
        }
      }
      return results;
    }
  }
}

export interface PatternSampleOptions {
  /** Shortest sample the caller can use. */
  minLength?: number;
  /** Longest sample the caller can use; also bounds generation work. */
  maxLength?: number;
  /** Maximum number of samples to return. */
  limit?: number;
}

/**
 * A bounded list of strings that match `pattern`. Empty when the pattern uses
 * unsupported syntax or cannot be parsed; the caller then falls back to its
 * own placeholder or reports that no valid value can be generated.
 */
export function patternSamples(pattern: string, options: PatternSampleOptions = {}): string[] {
  const minLength = Math.max(0, options.minLength ?? 0);
  const maxLength = Math.min(
    options.maxLength ?? Math.max(256, minLength * 2),
    MAX_SAMPLE_LENGTH,
  );
  if (maxLength < minLength) return [];
  const limit = Math.max(1, options.limit ?? 32);
  let node: RegexNode;
  try {
    node = new Parser(pattern).parse();
  } catch {
    return [];
  }
  let regex: RegExp;
  try {
    regex = new RegExp(pattern);
  } catch {
    return [];
  }
  const collect = (cap: number): string[] => {
    const generated = generate(node, { minLength, maxLength: cap, limit: limit * 4 });
    const seen = new Set<string>();
    const samples: string[] = [];
    for (const value of generated) {
      for (const candidate of paddedSamples(value, minLength)) {
        const length = characterLength(candidate);
        if (length < minLength || length > cap) continue;
        if (!isWellFormed(candidate) || !regex.test(candidate) || seen.has(candidate)) continue;
        seen.add(candidate);
        samples.push(candidate);
        if (samples.length >= limit) break;
      }
      if (samples.length >= limit) break;
    }
    return samples;
  };
  const samples = collect(maxLength);
  // Without an explicit cap the caller only got the default budget: a pattern
  // that needs more room (e.g. ^[a-z]{300}$) still gets one bounded retry.
  if (samples.length > 0 || options.maxLength !== undefined || maxLength >= MAX_SAMPLE_LENGTH) {
    return samples;
  }
  return collect(MAX_SAMPLE_LENGTH);
}
