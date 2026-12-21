import { createHash } from "node:crypto";
import { parseEnvEntries } from "./parse.js";

export interface Leak {
  file: string;
  line: number;
  kind: string;
  key?: string;
  /**
   * Commit the content was found in, for `scan --history`. The working tree,
   * index, and --since scans have no commit to attribute, so it stays unset.
   */
  commit?: string;
}

export interface FingerprintedLeak extends Leak {
  /**
   * SHA-256 of the matching line (trimmed). Baselines match on it, so a moved
   * line still matches while a changed value is reported again. It is a hash:
   * the secret itself never leaves the scanner.
   */
  fingerprint: string;
}

function lineFingerprint(line: string): string {
  return createHash("sha256").update(line.trim()).digest("hex");
}

/** The END line that closes the PEM block a BEGIN header opened. */
const PRIVATE_KEY_END = /-----END [A-Z0-9 ]*PRIVATE KEY(?: BLOCK)?-----/;

/**
 * For every line index, the index of the first END line at or after it (or
 * -1). Computed once per scan so a long PEM block is hashed whole without
 * making the scan quadratic on a file full of unterminated BEGIN headers.
 */
function nextPrivateKeyEnds(lines: string[]): number[] {
  const next = new Array<number>(lines.length + 1).fill(-1);
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    next[i] = PRIVATE_KEY_END.test(lines[i]) ? i : next[i + 1];
  }
  return next;
}

/**
 * Characters hashed for PEM block fingerprints in one scan. Hashing each block
 * whole keeps a baseline stable when a key moves or its body is edited, but a
 * crafted file (many BEGIN headers before one END) would hash the same long
 * suffix once per header - quadratic work on attacker-controlled input. The
 * budget bounds that: once it is spent, later headers fall back to the line
 * fingerprint, exactly like an unterminated block.
 */
const MAX_PEM_FINGERPRINT_CHARS = 8 * 1024 * 1024;

interface PemFingerprints {
  /** First END line at or after each line (see nextPrivateKeyEnds). */
  ends: number[];
  /** offsets[i] is the joined length of lines[0..i-1] plus one separator per line. */
  offsets: number[];
  /** Characters still allowed to be hashed. */
  budget: number;
}

function pemFingerprints(lines: string[]): PemFingerprints {
  const offsets = new Array<number>(lines.length + 1).fill(0);
  for (let i = 0; i < lines.length; i += 1) offsets[i + 1] = offsets[i] + lines[i].length + 1;
  return { ends: nextPrivateKeyEnds(lines), offsets, budget: MAX_PEM_FINGERPRINT_CHARS };
}

/**
 * Fingerprint of a PEM private key: the BEGIN header alone is identical for
 * every key of a type, so a baseline built from it would suppress a rotated or
 * newly added key forever. The whole block is hashed instead, however long it
 * is. An unterminated block (or one that begins and ends on the same line)
 * falls back to the line, and so does a block that does not fit in the scan's
 * remaining hash budget.
 */
function privateKeyFingerprint(lines: string[], start: number, state: PemFingerprints): string {
  // A block that begins and ends on the same line is complete on that line:
  // the next END belongs to another key, so hashing up to it would tie this
  // fingerprint to unrelated content and re-report the key when that changes.
  const end = state.ends[start] === start ? start : state.ends[start + 1];
  if (end === undefined || end === -1) return lineFingerprint(lines[start]);
  // The joined length of lines[start..end]: the offsets also count one
  // separator per line, and there is one separator fewer than lines.
  const length = state.offsets[end + 1] - state.offsets[start] - 1;
  if (length > state.budget) return lineFingerprint(lines[start]);
  state.budget -= length;
  return createHash("sha256").update(lines.slice(start, end + 1).join("\n")).digest("hex");
}

const SECRET_VALUE = [
  { kind: "aws-access-key", regex: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g },
  { kind: "github-token", regex: /\bgh[pousr]_[A-Za-z0-9_]{20,}\b/g },
  { kind: "github-fine-grained", regex: /\bgithub_pat_[A-Za-z0-9_]{20,}\b/g },
  { kind: "openai-key", regex: /\bsk-(?:proj|svcacct|admin)-[A-Za-z0-9_-]{20,}\b/g },
  { kind: "openai-key", regex: /\bsk-[A-Za-z0-9]{32,}\b/g },
  { kind: "openrouter-key", regex: /\bsk-or-v1-[a-f0-9]{64}\b/g },
  { kind: "anthropic-key", regex: /\bsk-ant-[A-Za-z0-9_-]{20,}\b/g },
  { kind: "groq-key", regex: /\bgsk_[A-Za-z0-9]{40,}\b/g },
  { kind: "perplexity-key", regex: /\bpplx-[A-Za-z0-9]{32,}\b/g },
  { kind: "xai-key", regex: /\bxai-[A-Za-z0-9]{60,}\b/g },
  { kind: "stripe-key", regex: /\b(?:sk|rk)_live_[A-Za-z0-9]{16,}\b/g },
  { kind: "stripe-webhook", regex: /\bwhsec_[A-Za-z0-9]{16,}\b/g },
  { kind: "private-key", regex: /-----BEGIN [A-Z0-9 ]*PRIVATE KEY(?: BLOCK)?-----/g },
  { kind: "age-secret-key", regex: /\bAGE-SECRET-KEY-1[0-9A-Z]{58}\b/g },
  // header.payload.signature, base64url: a Bearer token, a Supabase key, a
  // session token. The header is a JSON object, so it always starts "eyJ".
  // The lookbehind is what keeps this linear on a crafted line: `-` is both a
  // word boundary and a member of the class, so `\beyJ` restarted at every
  // repetition of "eyJ-" and each attempt consumed the rest of the line before
  // backtracking. A token character before "eyJ" means it is not the start of
  // a token, so only the first attempt can run.
  { kind: "jwt", regex: /(?<![A-Za-z0-9_-])eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/g },
  { kind: "slack-token", regex: /\bxox[abceprsd]-[A-Za-z0-9-]{10,}\b/g },
  { kind: "slack-webhook", regex: /\bhttps:\/\/hooks\.slack\.com\/services\/[A-Za-z0-9/_-]{10,}\b/g },
  { kind: "discord-webhook", regex: /\bhttps:\/\/(?:discord|discordapp)\.com\/api\/webhooks\/\d+\/[A-Za-z0-9_-]{20,}\b/g },
  { kind: "discord-bot-token", regex: /\b[MNO][A-Za-z0-9_-]{23,25}\.[A-Za-z0-9_-]{6}\.[A-Za-z0-9_-]{27,38}\b/g },
  { kind: "google-api-key", regex: /\bAIza[0-9A-Za-z_-]{35}\b/g },
  { kind: "google-oauth-client-secret", regex: /\bGOCSPX-[A-Za-z0-9_-]{20,}\b/g },
  { kind: "telegram-bot-token", regex: /\b\d{8,10}:[A-Za-z0-9_-]{35}\b/g },
  { kind: "npm-token", regex: /\bnpm_[A-Za-z0-9]{36}\b/g },
  { kind: "gitlab-token", regex: /\bglpat-[A-Za-z0-9_-]{20,}\b/g },
  { kind: "gitlab-runner-token", regex: /\bglrt-[A-Za-z0-9_-]{20,}\b/g },
  { kind: "huggingface-token", regex: /\bhf_[A-Za-z0-9]{30,}\b/g },
  { kind: "digitalocean-token", regex: /\bdop_v1_[a-f0-9]{64}\b/g },
  { kind: "sendgrid-key", regex: /\bSG\.[A-Za-z0-9_-]{22}\.[A-Za-z0-9_-]{43}\b/g },
  { kind: "shopify-token", regex: /\bshp(?:at|ss|ca|pa)_[a-fA-F0-9]{32}\b/g },
  { kind: "notion-token", regex: /\bsecret_[A-Za-z0-9]{43}\b/g },
  { kind: "notion-token", regex: /\bntn_[A-Za-z0-9]{40,}\b/g },
  { kind: "airtable-token", regex: /\bpat[A-Za-z0-9]{14}\.[a-f0-9]{64}\b/g },
  { kind: "sentry-token", regex: /\bsntrys_[A-Za-z0-9+/=_-]{60,}\b/g },
  { kind: "sonar-token", regex: /\bsq[up]_[a-f0-9]{40}\b/g },
  { kind: "databricks-token", regex: /\bdapi[a-f0-9]{32}\b/g },
  { kind: "replicate-token", regex: /\br8_[A-Za-z0-9]{37}\b/g },
  { kind: "mailchimp-key", regex: /\b[0-9a-f]{32}-us\d{1,2}\b/g },
  { kind: "brevo-key", regex: /\bxkeysib-[a-f0-9]{64}-[A-Za-z0-9]{16}\b/g },
  { kind: "planetscale-token", regex: /\bpscale_(?:tkn|pw|oauth)_[A-Za-z0-9_]{32,}\b/g },
  { kind: "dockerhub-token", regex: /\bdckr_pat_[A-Za-z0-9_-]{20,}\b/g },
  { kind: "rubygems-token", regex: /\brubygems_[A-Za-z0-9]{40,}\b/g },
  { kind: "pypi-token", regex: /\bpypi-AgEIcHlwaS5vcmc[A-Za-z0-9_-]{20,}\b/g },
  { kind: "twilio-api-key", regex: /\bSK[0-9a-fA-F]{32}\b/g },
  { kind: "plaid-token", regex: /\baccess-(?:sandbox|development|production)-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/g },
  { kind: "firebase-cloud-messaging", regex: /\bAAAA[A-Za-z0-9_-]{50,}:APA91b[A-Za-z0-9_-]{50,}\b/g },
  { kind: "square-token", regex: /\bsq0atp-[0-9A-Za-z_-]{22}\b/g },
  { kind: "linear-token", regex: /\blin_api_[A-Za-z0-9]{40}\b/g },
  { kind: "supabase-token", regex: /\bsbp_[a-f0-9]{40}\b/g },
  { kind: "pulumi-token", regex: /\bpul-[a-f0-9]{40}\b/g },
  { kind: "newrelic-key", regex: /\bNRAK-[A-Z0-9]{27}\b/g },
  { kind: "postman-key", regex: /\bPMAK-[a-f0-9]{24}-[a-f0-9]{34}\b/g },
  { kind: "slack-app-token", regex: /\bxapp-\d-[A-Z0-9]+-\d+-[A-Za-z0-9]{20,}\b/g },
  { kind: "vault-token", regex: /\bhv[rsb]\.[A-Za-z0-9_-]{24,}\b/g },
  { kind: "mapbox-secret-token", regex: /\bsk\.[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{20,}\b/g },
  { kind: "grafana-token", regex: /\bglsa_[A-Za-z0-9]{32}_[a-f0-9]{8}\b/g },
  { kind: "doppler-token", regex: /\bdp\.(?:pt|st|scim)\.[A-Za-z0-9]{40,}\b/g },
  { kind: "terraform-cloud-token", regex: /\b[A-Za-z0-9]{14}\.atlasv1\.[A-Za-z0-9]{60,}\b/g },
];

const SKIP_SCAN =
  /(^|\/)(\.env\.example|\.env\.sample|\.env\.template|package-lock\.json|pnpm-lock\.yaml|yarn\.lock|bun\.lockb|bun\.lock|Cargo\.lock|go\.sum)$/i;

/**
 * Text formats that can hold an assignment or an embedded credential. Keep
 * this to text: binary formats are never parsed as UTF-8.
 */
const SCAN_EXTENSIONS = new Set([
  "env", "ts", "tsx", "js", "jsx", "mjs", "cjs", "mts", "cts",
  "json", "jsonc", "json5", "yml", "yaml", "toml", "ini", "cfg", "conf",
  "properties", "xml", "md", "mdx", "py", "sh", "bash", "zsh", "fish",
  "ps1", "bat", "cmd", "go", "rs", "java", "kt", "kts", "rb", "php", "cs",
  "swift", "scala", "tf", "tfvars", "hcl", "sql", "txt", "rst", "adoc",
  "vue", "svelte", "astro", "pem", "key", "crt", "cer", "gradle", "groovy",
  "lua", "pl", "r", "dart", "ex", "exs", "erl", "hs", "clj", "cljs",
  "coffee",
  // Notebooks, structured logs, and infrastructure state often embed values.
  "ipynb", "jsonl", "ndjson", "tfstate", "hjson", "plist",
  // More text formats an assignment or a credential can hide in.
  "http", "rest", "graphql", "gql", "proto", "nix", "cmake", "mk", "sbt",
  "csv", "tsv", "html", "htm", "erb", "ejs", "hbs", "mustache", "jinja", "j2",
  "twig", "prisma", "sol", "zig", "nim", "jl", "rkt", "ml", "fs", "vb",
  "h", "hpp", "c", "cc", "cpp", "cxx", "m", "mm", "xaml",
  "csproj", "fsproj", "vbproj", "sln",
  // Extension-style credential files: app.secret, gh.token, prod.credentials.
  "secret", "secrets", "credentials", "passwd",
]);

/** Files that commonly hold credentials without having an extension. */
const SCAN_FILENAMES = new Set([
  "Dockerfile",
  "Containerfile",
  "Makefile",
  "Jenkinsfile",
  "Vagrantfile",
  "Procfile",
  ".npmrc",
  ".pypirc",
  ".netrc",
  ".git-credentials",
  ".htpasswd",
  ".pgpass",
  ".my.cnf",
  ".flaskenv",
  ".vault-token",
  ".terraformrc",
  ".babelrc",
  ".eslintrc",
  ".prettierrc",
  ".stylelintrc",
  ".swcrc",
  ".yamllint",
  "credentials",
  "kubeconfig",
  "id_rsa",
  "id_dsa",
  "id_ecdsa",
  "id_ed25519",
  "id_ed25519_sk",
  "id_ecdsa_sk",
  "Justfile",
  "justfile",
  "Rakefile",
  "Gemfile",
  "Pipfile",
  "Brewfile",
  "Podfile",
  "Fastfile",
  "Appfile",
  "Berksfile",
  "Earthfile",
  "Tiltfile",
  "Caddyfile",
  "go.mod",
  "go.work",
]);

/** Whether a file name is worth reading during a recursive secret scan. */
export function isScannableFile(name: string): boolean {
  if (!shouldScanFile(name)) return false;
  if (name.startsWith(".env")) return true;
  if (SCAN_FILENAMES.has(name)) return true;
  if (name.startsWith("Dockerfile.") || name.startsWith("Containerfile.")) return true;
  const dot = name.lastIndexOf(".");
  if (dot <= 0) return false;
  return SCAN_EXTENSIONS.has(name.slice(dot + 1).toLowerCase());
}

const SKIP_DIRS = new Set([
  "node_modules",
  ".git",
  "dist",
  "build",
  "out",
  "target",
  "coverage",
  ".next",
  ".nuxt",
  ".output",
  ".svelte-kit",
  ".angular",
  ".parcel-cache",
  ".venv",
  "venv",
  "__pycache__",
  "vendor",
  "bower_components",
  "storybook-static",
  ".turbo",
  ".cache",
  // Other VCS metadata and package-manager/tool caches: generated content,
  // never the project's own source.
  ".hg",
  ".svn",
  ".yarn",
  ".pnpm-store",
  ".gradle",
  ".tox",
  ".mypy_cache",
  ".pytest_cache",
  ".ruff_cache",
  ".nyc_output",
  ".webpack",
  ".rollup.cache",
  ".vite",
  ".docusaurus",
  ".serverless",
]);

function isEnvKey(key: string): boolean {
  if (!key) return false;
  const first = key.charCodeAt(0);
  const firstOk = first === 95 || (first >= 65 && first <= 90) || (first >= 97 && first <= 122);
  if (!firstOk) return false;
  for (let i = 1; i < key.length; i += 1) {
    const code = key.charCodeAt(i);
    const ok = code === 95 || (code >= 48 && code <= 57) || (code >= 65 && code <= 90) || (code >= 97 && code <= 122);
    if (!ok) return false;
  }
  return true;
}

interface Assignment {
  key: string;
  value: string;
}

/**
 * The key half of a structured assignment: an optional list dash, then a
 * quoted or plain key. Splitting the separator out keeps the work linear:
 * one regex with `\s*[:=]\s*` after a repeated key class backtracks over
 * every split of key and whitespace on a long non-matching line
 * (js/polynomial-redos), and a scanner reads arbitrary files.
 */
const STRUCTURED_KEY = /^(?:-\s+)?(?:"([^"\\]*)"|'([^']*)'|([A-Za-z_][A-Za-z0-9_.-]*))/;

/**
 * One assignment per line in a structured file: `key: value` (YAML, JSON
 * properties, log lines), `key = value` with a quoted or dotted key (TOML),
 * an optional list dash, and quoted keys. The value keeps the env parser's
 * rules (quotes, escapes, inline comments) by being re-parsed as one.
 */
function structuredAssignment(line: string): Assignment | undefined {
  const match = STRUCTURED_KEY.exec(line);
  if (!match) return undefined;
  const key = match[1] ?? match[2] ?? match[3] ?? "";
  if (!isStructuredKey(key)) return undefined;
  let index = match[0].length;
  while (index < line.length && /\s/.test(line[index])) index += 1;
  if (line[index] !== ":" && line[index] !== "=") return undefined;
  index += 1;
  while (index < line.length && /\s/.test(line[index])) index += 1;
  return { key, value: structuredValue(line.slice(index)) };
}

/**
 * `"key": "value"` pairs anywhere on a line, for JSON documents that put a
 * whole object on one line (JSON lines, minified config). `matchAll` iterates
 * a copy, so the shared `g` regex keeps no state between lines.
 */
const JSON_PAIR = /"([A-Za-z_][A-Za-z0-9_.-]*)"\s*:\s*"((?:[^"\\]|\\.)*)"/g;

/** A key from a structured file: env names plus `.` and `-` separators. */
function isStructuredKey(key: string): boolean {
  return /^[A-Za-z_][A-Za-z0-9_.-]*$/.test(key);
}

/** The value half of a structured assignment, with the env parser's rules. */
function structuredValue(raw: string): string {
  const entry = parseEnvEntries(`K=${raw}`)[0];
  return entry?.value ?? "";
}

/**
 * Every key/value assignment on a line, in source order. `.env`-style lines
 * come first (they are parsed by the env parser, including `export` and
 * comments); a structured line yields one assignment, and a JSON object on
 * one line can yield several. A commented-out assignment (`# TOKEN=...`)
 * still counts: it is committed to git like any other line.
 */
function assignmentPairs(line: string): Assignment[] {
  let trimmed = line.trim();
  if (trimmed.startsWith("#")) trimmed = trimmed.slice(1).trim();
  const entry = parseEnvEntries(trimmed)[0];
  if (entry && isEnvKey(entry.key)) return [{ key: entry.key, value: entry.value }];
  const structured = structuredAssignment(trimmed);
  if (structured) return [structured];
  const pairs: Assignment[] = [];
  for (const pair of trimmed.matchAll(JSON_PAIR)) {
    pairs.push({ key: pair[1], value: pair[2] });
  }
  return pairs;
}

/**
 * Key-name heuristic for fields that usually hold credentials. Shared with
 * `init`, which marks the same names as secret. Words match between any
 * non-alphanumeric separator (`_`, `.`, `-`, ...), so `DATABASE_PASSWORD`,
 * `spring.datasource.password`, and `x-api-key` are all recognized.
 */
const SECRET_KEY =
  /(?:^|[^A-Za-z0-9])(?:SECRET|TOKEN|PASSWORD|PASSWD|PWD|PASSPHRASE|CREDENTIALS?|AUTHORIZATION|AUTH|DSN|SALT|SIGNING|ENCRYPTION)(?:[^A-Za-z0-9]|$)|(?:API|PRIVATE|ACCESS|SECRET|ENCRYPTION)[^A-Za-z0-9]?KEY/i;

export function looksLikeSecretKey(key: string): boolean {
  return SECRET_KEY.test(key);
}

/**
 * Shannon entropy in bits per character. A provider-shaped token is caught by
 * its pattern; this is the fallback for the random-looking value of an unknown
 * provider.
 */
function shannonEntropy(value: string): number {
  const counts = new Map<string, number>();
  for (const char of value) counts.set(char, (counts.get(char) ?? 0) + 1);
  let entropy = 0;
  for (const count of counts.values()) {
    const p = count / value.length;
    entropy -= p * Math.log2(p);
  }
  return entropy;
}

/** Shortest value worth guessing about; real tokens are longer. */
const ENTROPY_MIN_LENGTH = 20;
/** One threshold for every alphabet: random hex sits near 4.0. */
const ENTROPY_THRESHOLD = 3.6;

/** One component of a filesystem path; a credential usually contains `=` or `+`. */
const PATH_SEGMENT = /^[A-Za-z0-9._~@-]+$/;
/** A file name at the end of a path, e.g. `production.pem`. */
const PATH_FILE_NAME = /\.[A-Za-z0-9]{1,8}$/;

/**
 * Whether a value names a file rather than being a secret itself. Absolute,
 * home, drive, and UNC paths are recognized by their prefix; a bare relative
 * path (`config/credentials.json`) has to look like one, so a random token
 * that happens to contain a slash is still scanned.
 */
function looksLikePath(value: string): boolean {
  if (/\s/.test(value)) return false;
  if (/^(?:[A-Za-z]:[\\/]|\/|\.{1,2}[\\/]|~[\\/]|\\\\)/.test(value)) return true;
  if (!/[\\/]/.test(value)) return false;
  // Trim trailing separators by hand: a `/[\\/]+$/` replace is flagged as a
  // polynomial regex on attacker-controlled input.
  let end = value.length;
  while (end > 0 && (value[end - 1] === "/" || value[end - 1] === "\\")) end -= 1;
  const trimmed = value.slice(0, end);
  if (!trimmed) return false;
  const segments = trimmed.split(/[\\/]/);
  if (segments.length < 2 || !segments.every((segment) => PATH_SEGMENT.test(segment))) {
    return false;
  }
  const last = segments[segments.length - 1];
  // A known file name, or an all-lowercase directory-ish path with no token
  // casing (`config/secrets/production-key`). Mixed case without an extension
  // is how random tokens look.
  return PATH_FILE_NAME.test(last) || segments.every((segment) => segment === segment.toLowerCase());
}

/** A value that starts with a URL scheme, e.g. `postgres://`. */
const URL_VALUE = /^[A-Za-z][A-Za-z0-9+.-]*:\/\//;

/** Passwords a documentation page puts in a URL: not a real credential. */
const PLACEHOLDER_PASSWORD =
  /^(?:pass|passwd|password|secret|pwd|changeme|change[-_]?me|example|placeholder|dummy|test|guest|xxx+|\*+|\.{3}|\$\{.+\}|<[^>]*>|\{[^}]*\})$/i;

/** Shortest embedded password reported: a shorter one is usually a placeholder. */
const URL_PASSWORD_MIN_LENGTH = 8;

/**
 * The password embedded in a URL value (`scheme://user:password@host`), when
 * it is long enough to be a credential and not a documentation placeholder.
 * A URL without userinfo, or with a user name only (`https://git@github.com`,
 * a Sentry DSN `https://public@o0.ingest.sentry.io/0`), carries no embedded
 * secret. The URL parser splits the userinfo on the last `@`, so a password
 * that itself contains one is read whole.
 */
function urlCredentialPassword(value: string): string | undefined {
  if (!URL_VALUE.test(value)) return undefined;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return undefined;
  }
  if (!url.host || !url.password) return undefined;
  let password = url.password;
  try {
    password = decodeURIComponent(password);
  } catch {
    // A malformed escape stays as written; it is still compared as a whole.
  }
  if (password.length < URL_PASSWORD_MIN_LENGTH || PLACEHOLDER_PASSWORD.test(password)) {
    return undefined;
  }
  return password;
}

/**
 * Whether a value assigned to a credential-looking key looks like an actual
 * secret rather than a placeholder, documentation, or filler. Deliberately
 * conservative: it is a heuristic, not a vault.
 */
export function looksHighEntropy(value: string): boolean {
  if (value.length < ENTROPY_MIN_LENGTH) return false;
  // A path is a reference to a secret, not the secret: PRIVATE_KEY=id_rsa.pem
  // must not be reported as a leaked value.
  if (looksLikePath(value)) return false;
  const lower = value.toLowerCase();
  if (/^[$<{]/.test(value)) return false; // $NAME, ${NAME}, <your-key>, {value}
  if (/(?:change|example|sample|placeholder|dummy|fake|test|your|todo|fixme|secret|password|token)/.test(lower)) {
    return false;
  }
  if (/abcdefghij|0123456789|9876543210/.test(lower)) return false;
  if (new Set(value).size < 8) return false;
  return shannonEntropy(value) >= ENTROPY_THRESHOLD;
}

/**
 * Characters re-read from separator boundaries when a key embeds a token. A
 * token can contain the same characters that split a key (`PREFIX_xoxb-..._END`
 * has a `-` inside the token), so the suffixes are what a provider pattern has
 * to see. A crafted key would make this quadratic; an exhausted budget drops
 * the key instead of echoing a possible secret.
 */
const KEY_SUFFIX_BUDGET = 16 * 1024;

/**
 * The variable name to report, or undefined when the key could itself be a
 * credential. A structured key is arbitrary file text (`{"sk-...": "v"}`,
 * `sk-...: v`), so echoing it verbatim would put a secret in every output
 * format and in a written baseline. A key is kept only when no provider
 * pattern matches it, no segment of it looks like a random token, and no
 * separator-delimited suffix of it matches a provider pattern.
 */
function attributableKey(key: string): string | undefined {
  if (key === "") return undefined;
  const segments = key.split(/[^A-Za-z0-9]+/).filter((segment) => segment !== "");
  // Every suffix that starts at a segment boundary: the token may be split by
  // its own separators, and a slice of it alone does not match the pattern.
  const suffixes: string[] = [];
  let budget = KEY_SUFFIX_BUDGET;
  const separator = /[^A-Za-z0-9]+/g;
  for (let match = separator.exec(key); match !== null; match = separator.exec(key)) {
    const suffix = key.slice(match.index + match[0].length);
    if (suffix === "") continue;
    if (suffix.length > budget) return undefined;
    budget -= suffix.length;
    suffixes.push(suffix);
  }
  for (const { regex } of SECRET_VALUE) {
    // The segments too: `MY_AKIA...` has a `\b` before the token only when it
    // is read on its own, not glued to the prefix.
    for (const candidate of [key, ...segments, ...suffixes]) {
      regex.lastIndex = 0;
      if (regex.test(candidate)) return undefined;
    }
  }
  // The entropy floor is per token, so an 8-character slice of a 35-character
  // random token is never flagged on its own; a mixed-case slice with a digit
  // is what a base64 token looks like, while a variable-name word is one case
  // and rarely carries a digit. Joining the segments and reusing the entropy
  // test was tried and flags ordinary long names (DATABASE_CONNECTION_URL).
  if (segments.some((segment) => looksHighEntropy(segment) || tokenLikeSegment(segment))) {
    return undefined;
  }
  return key;
}

/** A separator-split slice of a token: long enough, mixed case, and a digit. */
function tokenLikeSegment(segment: string): boolean {
  return (
    segment.length >= 8 &&
    /[a-z]/.test(segment) &&
    /[A-Z]/.test(segment) &&
    /[0-9]/.test(segment)
  );
}

export function shouldScanFile(file: string): boolean {
  return !SKIP_SCAN.test(file.replaceAll("\\", "/"));
}

type IgnoreDirective = "line" | "next-line" | "file";

/** Leading comment punctuation, so a marker line works in any comment syntax. */
const COMMENT_LEADER = /^\s*(?:#+|\/\/+|\/\*+|<!--|--+|;+|%+)\s*/;

/**
 * Whether a line *starts* with a marker (after comment punctuation) and the
 * marker is a whole word. The file-level marker uses this instead of "appears
 * anywhere": documentation that mentions `envsentinel-ignore-file` (this
 * repository's README does) must not exempt the whole file from scanning.
 */
function startsWithMarker(line: string, marker: string): boolean {
  const text = line.replace(COMMENT_LEADER, "");
  if (!text.startsWith(marker)) return false;
  return !/[\w-]/.test(text.charAt(marker.length));
}

/**
 * Suppression markers, in the spirit of eslint-disable: `envsentinel-ignore`
 * skips its line, `envsentinel-ignore-next-line` the following one, and
 * `envsentinel-ignore-file` the whole file. The first two may trail code or
 * sit in a comment; the file marker has to be at the start of its line. They
 * are exact, case-sensitive words, so a near miss does not hide a leak. The
 * scan is line-based, so the marker works in any comment syntax (`#`, `//`, `--`, ...).
 */
function ignoreDirective(line: string): IgnoreDirective | undefined {
  if (startsWithMarker(line, "envsentinel-ignore-file")) return "file";
  if (/\benvsentinel-ignore-next-line\b/.test(line)) return "next-line";
  // (?!-) keeps `envsentinel-ignore-next` from being read as the line marker.
  if (/\benvsentinel-ignore\b(?!-)/.test(line)) return "line";
  return undefined;
}

export function shouldSkipDir(name: string): boolean {
  return SKIP_DIRS.has(name);
}

/**
 * Whether a path relative to the scan root lies under a directory the built-in
 * skip list excludes. The tree walker prunes these while walking; paths that
 * come from git (`--staged`, `--since`, `--history`) have to be filtered
 * explicitly, or a secret in `node_modules`/`dist`/... is reported there but
 * not by `scan .`. The last segment is the file name, left to isScannableFile.
 */
export function shouldSkipScanPath(path: string): boolean {
  const parts = path.replaceAll("\\", "/").split("/");
  parts.pop();
  return parts.some((part) => shouldSkipDir(part));
}

export interface ScanOptions {
  /** Also flag high-entropy values assigned to credential-looking keys, and passwords embedded in URLs. */
  entropy?: boolean;
}

export function scanText(file: string, source: string, options: ScanOptions = {}): Leak[] {
  return scanTextWithFingerprints(file, source, options);
}

/** `scanText` plus the line fingerprint used to match baselines. */
export function scanTextWithFingerprints(
  file: string,
  source: string,
  options: ScanOptions = {},
): FingerprintedLeak[] {
  if (!shouldScanFile(file)) return [];
  // The env parser accepts LF, CRLF, and a lone CR; the scanner has to see
  // the same lines or line numbers, keys, and baselines all drift.
  const lines = source.split(/\r\n|\n|\r/);
  // A file-level marker anywhere wins; the usual place is the top of a fixture
  // that exists only to hold fake credentials.
  if (lines.some((line) => ignoreDirective(line) === "file")) return [];
  const leaks: FingerprintedLeak[] = [];
  let ignoreNext = false;
  let keyState: PemFingerprints | undefined;
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    const directive = ignoreDirective(line);
    if (ignoreNext) {
      ignoreNext = false;
      // A marker on the ignored line still points at the line after it.
      if (directive === "next-line") ignoreNext = true;
      continue;
    }
    if (directive === "line") continue;
    // `next-line` only skips the following line: the marker line itself is
    // still scanned, so a secret trailing the marker is not hidden.
    if (directive === "next-line") ignoreNext = true;
    const pairs = assignmentPairs(line);
    // With several assignments on one line (a JSON object) the variable that
    // owns a matched token cannot be told apart, so the key is only attributed
    // when the line has exactly one. It is resolved lazily and only for a line
    // that produced a finding: deciding whether a key is safe to echo costs
    // another pass over every provider pattern, and most lines are clean.
    let key: string | undefined;
    let keyResolved = false;
    const leakKey = (): string | undefined => {
      if (!keyResolved) {
        keyResolved = true;
        key = pairs.length === 1 ? attributableKey(pairs[0].key) : undefined;
      }
      return key;
    };
    let known = false;
    for (const { kind, regex } of SECRET_VALUE) {
      regex.lastIndex = 0;
      if (regex.test(line)) {
        known = true;
        leaks.push({
          file,
          line: i + 1,
          kind,
          key: leakKey(),
          fingerprint:
            kind === "private-key"
              ? privateKeyFingerprint(lines, i, (keyState ??= pemFingerprints(lines)))
              : lineFingerprint(line),
        });
      }
    }
    // The fallback only runs when no provider pattern already explained the
    // line, so one value never produces two findings. One entropy finding per
    // line: a URL with an embedded password first (the value itself is the
    // credential, whatever the key is called), then the first
    // credential-looking assignment.
    if (options.entropy && !known) {
      const urlPair = pairs.find((pair) => urlCredentialPassword(pair.value) !== undefined);
      const guess =
        urlPair ??
        pairs.find((pair) => looksLikeSecretKey(pair.key) && looksHighEntropy(pair.value));
      if (guess) {
        leaks.push({
          file,
          line: i + 1,
          kind: urlPair ? "url-credentials" : "high-entropy-string",
          key: attributableKey(guess.key),
          fingerprint: lineFingerprint(line),
        });
      }
    }
  }
  return leaks;
}

export function diffExample(
  exampleKeys: string[],
  actualKeys: string[],
): { missing: string[]; extra: string[] } {
  const example = new Set(exampleKeys);
  const actual = new Set(actualKeys);
  return {
    missing: [...example].filter((k) => !actual.has(k)),
    extra: [...actual].filter((k) => !example.has(k)),
  };
}
