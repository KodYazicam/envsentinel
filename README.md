<p align="center">
  <img src="assets/banner.svg" alt="envsentinel" width="100%">
</p>

<p align="center">
  <strong>Stop shipping broken env files.</strong><br/>
  Schema validation, secret scan, <code>.env.example</code> and TypeScript types from one JSON file.
</p>

<p align="center">
  <a href="https://github.com/KodYazicam/envsentinel/actions"><img src="https://img.shields.io/github/actions/workflow/status/KodYazicam/envsentinel/ci.yml?style=flat-square" alt="CI"></a>
  <a href="https://www.npmjs.com/package/@kodyazicam/envsentinel"><img src="https://img.shields.io/npm/v/@kodyazicam/envsentinel?style=flat-square" alt="npm"></a>
  <img src="https://img.shields.io/badge/node-%3E%3D20-339933?style=flat-square" alt="Node">
  <img src="https://img.shields.io/badge/license-Apache--2.0-2ea44f?style=flat-square" alt="License">
  <img src="https://img.shields.io/badge/author-KodYazicam-0D0D0D?style=flat-square" alt="Author">
</p>

---

`envsentinel` is the missing linter for environment variables. Point it at `env.schema.json` and it will:

- **check** — coerce and validate `.env`, optionally expanding `${VAR}` references and filling gaps from `process.env`
- **scan** — find AWS / GitHub / GitLab / OpenAI / OpenRouter / Anthropic / Groq / Perplexity / Stripe / Slack / Discord / Google / Telegram / npm / Hugging Face / DigitalOcean / SendGrid / Shopify / Square / Linear / Supabase / Pulumi / New Relic / Postman / Notion / Airtable / Sentry / Sonar / Databricks / Replicate / Mailchimp / Brevo / PlanetScale / Docker Hub / RubyGems / PyPI / Twilio / Plaid / Firebase / xAI / Vault / Mapbox / Grafana / Doppler / Terraform Cloud / age / JWT / PEM secrets (skips `.env.example` and lockfiles)
- **example** — generate `.env.example` (postgres URLs get `postgres://…`, not `https://example.com`)
- **types** — generate `env.d.ts` (`Env` plus `ProcessEnv` string fields)
- **diff** — compare `.env` against `.env.example` (the classic “works on my machine” bug)
- **init** — infer a schema from an existing `.env` (types, required, secret-looking keys, comments as descriptions)
- **doctor** — one health check: schema, validation, git hygiene, generated files, optional secret scan

```bash
npx @kodyazicam/envsentinel check
```

Or install it globally:

```bash
npm install -g @kodyazicam/envsentinel
envsentinel check
```

This is a **linter**, not a vault. A green `scan` does not mean “no secrets in git.” See [SECURITY.md](./SECURITY.md).

## Table of contents

- [Requirements](#requirements)
- [Install](#install)
- [Quick start](#quick-start)
- [Bootstrap a schema](#bootstrap-a-schema)
- [MCP server for AI agents](#mcp-server-for-ai-agents)
- [Schema](#schema)
- [CLI](#cli)
- [What `check` actually reads](#what-check-actually-reads)
- [GitHub Action](#github-action)
- [CI](#ci)
- [Git hooks](#git-hooks)
- [Library](#library)
- [Troubleshooting](#troubleshooting)
- [FAQ](#faq)
- [License](#license)

## Requirements

- Node.js **20+**
- `env.schema.json` or `envsentinel.schema.json` in the project (or `--schema`)

## Install

Global CLI:

```bash
npm install -g @kodyazicam/envsentinel
envsentinel check
```

One-off use:

```bash
npx @kodyazicam/envsentinel check
```

Library:

```bash
npm install @kodyazicam/envsentinel
```

From source:

```bash
git clone https://github.com/KodYazicam/envsentinel.git
cd envsentinel
npm ci
npm test
npm run build
node dist/cli.js check
# optional: npm link   →  envsentinel check
```

## Quick start

1. Write `env.schema.json` (copy the demo in this repo if you want a start).
2. `node dist/cli.js example` → `.env.example`
3. Copy to `.env` and fill real values.
4. `envsentinel check` in local scripts and CI.
5. `envsentinel types -o src/env.d.ts` so TypeScript knows the keys.

Broken JSON in the schema is a **clear error**, not a stack trace. Unknown `type` values are rejected up front.

## Bootstrap a schema

Already have a `.env`? Infer the schema instead of writing it by hand:

```bash
envsentinel init                                  # writes env.schema.json from .env
envsentinel init --env .env.local -o env.schema.json
envsentinel init -o -                             # print to stdout
```

Types come from the values (`number`, `boolean`, `url`, `email`, `json`, otherwise `string`), keys that look secret get `"secret": true` (whatever the inferred type), and comment lines directly above a key become its `description` (a comment block that contains a secret-shaped token, an assignment, a credential-style `key: value` line, or a URL with embedded credentials is dropped, so a commented-out credential cannot land in the committed schema). Values are **never** copied into the schema: an existing `.env` can hold production secrets while the schema is meant to be committed. An existing schema is only replaced with `--force`, and the env file it reads is never a valid output path: `init --force -o .env` is refused (also through a symlink) instead of replacing the env file with JSON.

## MCP server for AI agents

`envsentinel` can run as a stdio [Model Context Protocol](https://modelcontextprotocol.io) server, so Claude Desktop, Claude Code, Cursor, and other MCP clients can validate environment files and scan for leaks as tools:

```bash
envsentinel mcp
```

| Tool | What it does |
| --- | --- |
| `validate_env` | Validates `.env` against the schema and returns issues/counts, never values. `expand: true` resolves `${VAR}` references first, like `check --expand`. |
| `scan_secrets` | Scans a directory or text for leaked secrets and returns file:line/kind, never values. |
| `generate_example` | Returns generated `.env.example` content without writing it. |
| `generate_types` | Returns generated `env.d.ts` content without writing it. |
| `init_schema` | Infers an `env.schema.json` from `.env` and returns it without writing it (values are never copied). |
| `diff_env` | Compares `.env` with `.env.example` and returns missing/extra keys. |
| `doctor` | Runs the whole project health check (schema, env, validation, git hygiene, generated files, optional secret scan) and returns per-check status with next steps, never values. |

Example client configuration:

```json
{
  "mcpServers": {
    "envsentinel": {
      "command": "npx",
      "args": ["-y", "@kodyazicam/envsentinel", "mcp"]
    }
  }
}
```

For Claude Code:

```bash
claude mcp add envsentinel -- npx -y @kodyazicam/envsentinel mcp
```

The MCP command is optional: normal CLI and library use does not load the SDK. The MCP dependencies are installed by default; if you install with `--omit=optional`, install them explicitly with `npm install @modelcontextprotocol/server zod`.

## Schema

```json
{
  "name": "api",
  "fields": {
    "PORT": { "type": "number", "default": "3000", "description": "HTTP port" },
    "DATABASE_URL": { "type": "url", "required": true, "description": "Postgres connection string" },
    "NODE_ENV": { "type": "enum", "values": ["development", "test", "production"] },
    "DEBUG": { "type": "boolean", "required": false }
  }
}
```

| Type | Coercion | Example placeholder |
| --- | --- | --- |
| `string` | as-is | `change-me` when required or `secret`, otherwise empty |
| `number` | `Number`, must be finite (and within `min`/`max` when set) | `0`, clamped to `min`/`max` |
| `boolean` | `true/false/1/0/yes/no/on/off` | `false` |
| `url` | absolute URL with an allowed scheme (`https`, `postgres`, `redis`, `mysql`, `mongodb`, `amqp`, `sqlite`) | provider-aware: `postgres://…`, `https://api.github.com`, `https://project.supabase.co`, … |
| `email` | simple `a@b.c` | `dev@example.com` |
| `enum` | must be in `values` | first value |
| `json` | `JSON.parse` | `{}` |

`javascript:` and `file:` URLs are **rejected**. Empty values fall back to `default` when one is declared (`PORT=` with `"default": "3000"` is valid). A `url` value must also be exactly what the URL parser reads: leading/trailing whitespace and embedded tabs or newlines are rejected instead of being silently stripped, and a `number` value follows JavaScript `Number()`, so hex, binary and octal literals (`0x10`, `0b101`, `0o17`) are accepted as well - `init` only infers plain decimals as numbers.

Field flags:

- `required` — default **true**. Set `false` to allow missing keys.
- `default` — used when the key is absent or empty. It must be a string that coerces for the field type.
- `secret` — placeholder becomes `change-me`.
- `description` — comment above the example line. `*/` in descriptions cannot break generated TS comments.
- `pattern` — a regular expression the raw value must match, checked before type coercion (so it works for every field type). An invalid regex, or a `default` that does not match, is a schema error.
- `min` / `max` — inclusive numeric bounds for `number` fields (rejected on any other type). A value outside them is an error, and a `default` must be inside them.
- `integer` — set `true` to reject a fractional value on a `number` field (rejected on any other type). JSON Schema's `integer` type imports with this marker.
- `minLength` / `maxLength` — bounds on the raw value string, like `pattern`, for textual fields (`string`, `url`, `email`, `enum`, `json`; rejected on `number` and `boolean`). Length is counted in characters (Unicode code points), so an emoji is one character, as in JSON Schema. Both are non-negative integers with `minLength` <= `maxLength`. A `maxLength` of `0` needs `required: false`, because an empty value counts as missing.

Field metadata is validated when the schema loads: `required` and `secret` must be booleans, `default` and `description` must be strings, `values` is only allowed on `enum` fields, enum values must be unique strings, `min`/`max` are finite numbers only on number fields, `integer` is a boolean only on number fields, and `minLength`/`maxLength` are non-negative integers with `min` <= `max` and `minLength` <= `maxLength`. Generated `.env.example` lines are escaped, so a newline in a name, description, default, or enum value cannot add an assignment.

`example` verifies every placeholder against the same rules `check` uses. It satisfies `pattern`, the length bounds, enum values, and the numeric bounds whenever a matching value can be derived from the pattern; when a required field's constraints cannot be satisfied at all, it fails with the field name and asks for a matching `default` instead of writing an invalid example.

### JSON Schema import

A standard [JSON Schema](https://json-schema.org) (Draft 2020-12) is accepted anywhere an envsentinel schema is: `--schema`, the MCP `schema` input, or `env.schema.json`. It is auto-detected when the document has no `fields` map and either declares a `json-schema.org` `$schema` or has `properties` at an object root.

```json
{
  "$schema": "https://json-schema.org/draft/2020-12/schema",
  "title": "api",
  "type": "object",
  "required": ["DATABASE_URL"],
  "properties": {
    "PORT": { "type": "integer", "default": 3000, "description": "HTTP port" },
    "DATABASE_URL": { "type": "string", "format": "uri" },
    "NODE_ENV": { "type": "string", "enum": ["development", "test", "production"] },
    "DEBUG": { "type": "boolean", "default": false }
  }
}
```

| JSON Schema | envsentinel |
| --- | --- |
| `type: string \| number \| boolean` | the matching type |
| `type: integer` | `number` with `integer: true` (a fractional value is rejected) |
| `format: email` / `uri` / `url` | `email` / `url` |
| `enum` / `const` | `enum` |
| `type: object` / `array` | `json` |
| `required: [...]` | `required: true` for those fields, `false` for the rest |
| `default` | stringified (`3000`, `false`, `{"a":1}`) |
| `pattern` | `pattern`, for string-typed properties (JSON Schema applies it to strings only) |
| `minimum` / `maximum` | `min` / `max`, for number-typed properties |
| `minLength` / `maxLength` | same name, for string-typed properties (and enum) |
| `description` or `title` | field description |
| `writeOnly: true` or `x-envsentinel.secret: true` | `secret` |
| `$ref: "#/$defs/..."` (local pointer) | resolved before conversion; sibling keywords merge over the target |

`type` arrays are accepted when at most one non-`null` type remains (`["string", "null"]`). Boolean property schemas are accepted too: `true` becomes an optional string field, while `false` (a property that can never have a value) is rejected. Local `$ref` pointers (`#/$defs/...`, `#/definitions/...`, including chained refs and escaped tokens) are resolved against the same document, with sibling keywords merged over the target; external references and cycles are clear errors. Structural keywords that would change which fields exist (`allOf`, `anyOf`, `oneOf`, `not`, `if`/`then`/`else`, `patternProperties`, ...) are rejected with a clear error. Other assertions (`exclusiveMinimum`, `multipleOf`, `minItems`, ...) are not enforced by envsentinel; use envsentinel's own schema language (which supports `pattern`, `min`/`max`, `integer`, and `minLength`/`maxLength`) if you need that validation. `enum`/`const` takes precedence over a declared `type` or `format`: members are kept whatever the declared type says (an env value is always a string), `format` does not narrow them (it is an annotation in JSON Schema), and `pattern`, the length bounds and the numeric bounds still apply to each member by its own JSON type.

## CLI

```bash
envsentinel check [--schema file] [--env file] [--strict] [--strict-file] [--expand] [--fix] [--json | --github] [--workspace]
envsentinel scan [dir | -] [--exclude path]... [--staged | --since ref | --history [--depth n]] [--entropy] [--json | --sarif | --github] [--baseline file | --write-baseline file]
envsentinel example [--schema file] [-o | --out .env.example] [--check] [--workspace]
envsentinel types [--schema file] [-o | --out env.d.ts] [--check] [--workspace]
envsentinel diff [--example .env.example] [--env .env] [--json] [--workspace]
envsentinel init [--env .env] [-o | --out env.schema.json] [--force]
envsentinel doctor [--schema file] [--env file] [--example file] [--types file] [--json | --github] [--scan] [--strict] [--workspace]
envsentinel hook [install | uninstall | status]
envsentinel mcp
envsentinel --help
envsentinel --version
```

Default schema: `env.schema.json`, then `envsentinel.schema.json`.  
Default env file: `.env`.

| Flag | Meaning |
| --- | --- |
| `--strict` | Warnings (unknown keys, duplicate assignments) in the env file are errors, not warnings; with `doctor`, any warning check fails the run |
| `--strict-file` | Do not fill missing schema keys from `process.env` (with `--expand`, references do not resolve against it either) |
| `--expand` | `check` resolves `$NAME` / `${NAME}` references (also `${NAME:-default}` / `${NAME-default}`, nested defaults, and a backslash-escaped dollar) before validating, against the env file and, unless `--strict-file`, `process.env`. An undefined, circular, or too-deep reference is a warning and expands to empty |
| `--fix` | `check` appends missing keys that have a `default` to the env file (created if absent), then validates. Only key names are reported |
| `--json` | `check` / `scan` / `diff` / `doctor` print one machine-readable JSON object instead of the human report |
| `--github` | `check` prints GitHub Actions annotations (`::error` / `::warning`, `::notice` for `--fix`ed keys) with the env file and assignment line; `scan` prints one `::error` per leak with file, line, kind, and variable name; `doctor` prints one `::error` / `::warning` per failing check (with its hints). Cannot be combined with `--json` (or `--sarif` for `scan`) |
| `--sarif` | `scan` prints a SARIF 2.1.0 log instead (for GitHub code scanning); cannot be combined with `--json` |
| `--exclude` | `scan` skips a file or directory (resolved from the current directory); repeat the flag for more paths |
| `--staged` | `scan` reads the content staged in git (the index) instead of the working tree, for a pre-commit hook (see [Git hooks](#git-hooks)); cannot be combined with a target |
| `--since` | `scan` reads only the working-tree files that differ from a git ref; cannot be combined with `--staged` or a target |
| `--history` | `scan` reads the blobs touched by the last commits reachable from HEAD instead of the working tree and reports the oldest scanned commit that still contains each finding; cannot be combined with a target, `--staged`, or `--since` |
| `--depth` | `scan --history` walks this many commits (default `100`); `--depth all` walks the whole history |
| `--entropy` | `scan` also flags long random-looking values assigned to credential-like keys, and passwords embedded in URL values (a heuristic, off by default) |
| `--scan` | `doctor` also scans the tree for leaked secrets (the skip list and `.envsentinelignore` apply) |
| `--baseline` | `scan` suppresses the findings recorded in a baseline file (same file, kind, and line fingerprint); only new findings fail the run |
| `--write-baseline` | `scan` records the current findings into a baseline file instead of reporting them; `-` prints it to stdout |
| `--check` | `example` / `types` verify that the output file is current instead of writing it (exit 1 when stale or missing) |
| `--workspace` | `check` / `example` / `types` / `diff` / `doctor` run in every package of `envsentinel.workspace.json` |
| `-o, --out` | Output path for `example` / `types` / `init` (default `.env.example` / `env.d.ts` / `env.schema.json`); `-` prints to stdout |
| `--force` | `init` replaces an existing schema file |

Generated output never replaces an env file: `example`, `types`, `init`, and `scan --write-baseline` refuse a path named `env`, `.env`, `.envrc`, `.env.*` (other than `.env.example` / `.env.sample` / `.env.template`), or `*.env`, directly or through a symlink. `init` also refuses a hardlink to the env file it reads.

Every value flag also accepts the `--flag=value` form, for example `--schema=env.schema.json` or `-o=env.d.ts`. Unknown options and unexpected positional arguments are errors, a value flag given twice is an error too (only `--exclude` repeats), `-o` cannot be combined with its alias `--out`, and `--` ends option parsing so a path that starts with `-` can still be scanned:

```bash
envsentinel scan -- -generated
```

### Monorepos

In a monorepo every package usually has its own `env.schema.json` and `.env`. List the package directories once in `envsentinel.workspace.json` at the repository root:

```json
{ "packages": ["apps/*", "packages/*"] }
```

`*` matches inside a single path segment; every matched directory is a package. Wildcards skip hidden directories and build/vendor output (`node_modules`, `dist`, `coverage`, ...); list such a directory explicitly if it really is a package. A pattern may not contain `..`, and a package that resolves outside the workspace root (for example through a symlink) is an error, so a committed workspace file cannot point `--fix` or `example` at an arbitrary directory. Then pass `--workspace`:

```bash
envsentinel check --workspace --strict-file
envsentinel check --workspace --json   # one aggregate object
envsentinel example --workspace
envsentinel types --workspace
envsentinel diff --workspace
envsentinel doctor --workspace
```

Options apply to each package and resolve relative to that package (so `--schema custom.json` means `<package>/custom.json`). Human output prefixes each package with `# apps/api`. `example` / `types` write one file per package, so `-o -` (print to stdout) is refused with `--workspace` instead of concatenating several files. A package that cannot load is reported and the remaining packages still run; the exit code is 1 if any package fails. `check --workspace --json` prints a single document:

```json
{ "ok": false, "packages": [{ "package": "apps/api", "ok": true, "env": ".env", "variables": 2, "issues": [] }] }
```

`--json` never contains **values** — only issue metadata, counts, and leak locations — so piping the report into CI logs or another tool cannot leak secrets:

```json
{ "ok": false, "env": ".env", "variables": 0,
  "issues": [{ "key": "DATABASE_URL", "message": "required", "severity": "error" }] }
```

`diff --json` prints the same shape as the MCP `diff_env` tool (`{ ok, example, env, missing, extra }`), and `diff --workspace --json` prints one aggregate `{ ok, packages }` object instead of one object per package.

### Doctor

`doctor` is the one-command health check. It never changes anything, and every check is independent: one broken file still produces a full report.

```bash
envsentinel doctor
envsentinel doctor --scan --json
```

| Check | What it verifies |
| --- | --- |
| `schema` | The schema is discoverable and parses (error when missing or invalid) |
| `env` | The env file exists and parses (warning when missing; duplicate assignments and unreadable lines warn) |
| `validate` | The env file validates against the schema, **file content only** (no `process.env` fill) |
| `git` | For `.env*` files that are not examples: tracked by git is an error, not ignored is a warning, and not being in a repository is skipped |
| `example` | `.env.example` exists and matches `envsentinel example` (warning when missing, error when stale) |
| `types` | `env.d.ts` matches `envsentinel types` **when it exists** (skipped otherwise) |
| `scan` | Only with `--scan`: the tree has no leaked secrets |

`--schema`, `--env`, `--example`, and `--types` change which files are inspected. Warnings do not fail the run unless `--strict` is set. With `--workspace` it runs in every package of `envsentinel.workspace.json` (options resolve per package, like the other workspace commands) and `--json` prints one aggregate `{ ok, packages }` object instead of one report per package. `--json` prints one object (`{ ok, checks }`, each check with `id`, `status`, `message`, and optional `details`) and never an env value; `--github` prints one Actions annotation per failing check instead, so `doctor` can annotate a pull request in CI:

```json
{ "ok": false,
  "checks": [{ "id": "git", "status": "error", "message": ".env is tracked by git",
               "details": ["untrack it: git rm --cached .env"] }] }
```

Exit codes:

| Command | `0` | `1` |
| --- | --- | --- |
| `check` | no errors (warnings still print unless `--strict`) | missing/invalid required fields, or warnings with `--strict` |
| `scan` | no leaks (or every leak is baselined) | at least one leak (with `--baseline`: a new one) |
| `diff` | keys match, or only extras | missing keys from the example |
| `example` / `types` | wrote the file | schema missing / I/O error |
| `init` | wrote the schema (or printed it) | env file missing, schema exists without `--force`, I/O error |
| `doctor` | every check passes (warnings are allowed without `--strict`) | any error, or any warning with `--strict` |

## What `check` actually reads

1. Parse `--env` (default `.env`). Quoted values and `export KEY=` are supported. `#` comments are ignored. A quoted value may span multiple lines (PEM keys, JSON blobs): the closing quote ends it, and lines inside are kept verbatim. Inside double quotes only `\n`, `\r`, `\t`, `\"`, `\'` and `\\` are decoded; any other backslash is kept as-is, so `"C:\Users\me"` stays a Windows path.
2. With `--expand`, resolve `$NAME` / `${NAME}` references (also `${NAME:-default}` and `${NAME-default}`, with the default word expanded too) before validating. A name assigned in the file wins over `process.env`; a reference to the key being expanded reads `process.env` (or the default) instead of its own assignment, so `PORT=${PORT:-3000}` works. `\$` is a literal `$`. An undefined, circular, or too-deep reference is a warning and expands to empty; the warning names the key and the reference, never a value.

   ```dotenv
   DB_HOST=localhost
   DATABASE_URL=postgres://${DB_HOST}:5432/app
   PORT=${PORT:-3000}
   ```

3. Unless `--strict-file`, for keys **declared in the schema only**, fill gaps from `process.env` (CI-friendly). Extra OS env vars are **not** treated as unknown keys.
4. Coerce + validate. Unknown keys that appear in the **file** are warnings, and so is a key assigned more than once (the last value wins) — or errors with `--strict`.
5. A line that is neither blank, a comment, nor a readable assignment (`KEY: value`, `BAD-KEY=x`, `1BAD=x`, `=x`, stray prose) is a warning with its line number, so a typo cannot silently look like a missing variable. The line content is never echoed (a malformed line can hold a secret), only its number and a reason; `--strict` turns these into errors and `--json` / `--github` carry the line like any other issue.

With `--fix`, missing keys that declare a `default` are appended to the env file before validation (the file is created when needed). Existing lines and keys are preserved, values are escaped, and only key names are printed. `--json` adds a `fixed` array of those names.

`scan` walks text and source files: `.env*`, `.ts`/`.tsx`, `.js`/`.jsx`, `.mjs`/`.cjs`, `.json`, `.yml`/`.yaml`, `.toml`, `.ini`, `.properties`, `.xml`, `.md`, `.py`, `.sh`, `.go`, `.rs`, `.java`, `.rb`, `.php`, `.tf`/`.tfvars`, `.sql`, `.pem`/`.key`/`.crt`, `.ipynb`, `.jsonl`, `.tfstate`, `.plist`, `.graphql`, `.nix`, `.h`/`.cpp`, and more, plus extensionless credential files (`Dockerfile`, `.npmrc`, `.pypirc`, `.netrc`, `.git-credentials`, `.htpasswd`, `.pgpass`, `.vault-token`, `id_rsa`, `credentials`, `kubeconfig`, `Gemfile`, `go.mod`, ...). It skips `node_modules`, `.git`, `.hg`, `.svn`, `dist`, `build`, `coverage`, `.venv`, `vendor`, `.yarn`, `.pnpm-store`, `.gradle`, `.env.example`, `.env.sample`, `.env.template`, and lockfiles so documented placeholders do not fail CI. With `--json` it prints one JSON object on stdout and nothing on stderr. `--sarif` prints a SARIF 2.1.0 log instead, ready for GitHub code scanning or any other SARIF consumer; it reports the leak kind, file, line, and variable name, never the secret value:

```bash
envsentinel scan . --sarif > envsentinel.sarif
```

With `--github`, each leak becomes a GitHub Actions annotation (`::error file=...,line=...`) instead, so it shows up inline on the pull request diff; baselines still apply, and nothing is printed when the scan is clean:

```bash
envsentinel scan . --github
```

`--entropy` adds a heuristic on top of the provider patterns: a long value (20+ characters) with high Shannon entropy assigned to a credential-looking key (`*_KEY`, `TOKEN`, `SECRET`, `PASSWORD`, ...) is reported as `high-entropy-string`, even when no provider pattern knows its format. A URL value that carries its own password (`postgres://user:password@host/db`, `redis://:password@host`) is reported as `url-credentials` whatever the key is called, because the value itself is the credential; placeholders (`https://user:pass@host`) and user-name-only URLs (`https://git@github.com/...`) are skipped. Assignments are read from `.env` lines and from structured lines (`"key": "value"`, `key: value`, `key = value`), so JSON, YAML, and TOML configs are covered too. It is off by default because it guesses: obvious placeholders, `$VAR` references, repeated filler, and sequential strings are skipped, and a line already matched by a provider pattern is not reported twice. Adopt it with a baseline in a repository that has legitimate random-looking values:

```bash
envsentinel scan . --entropy
```

Extra paths can be skipped with a repeatable `--exclude` (a file or a whole directory, resolved from the current directory). It complements the built-in skip list, for example to ignore intentional fixture trees:

```bash
envsentinel scan . --exclude fixtures --exclude generated/
```

A committed `.envsentinelignore` at the scan root is read automatically, so a repository keeps its skip list in one reviewable file instead of repeating `--exclude` in every command:

```text
# .envsentinelignore
fixtures
generated/*.json
```

One pattern per line, relative to that directory; blank lines and `#` comments are ignored. `*` matches inside a single path segment, `**` matches any number of segments (`**/fixtures` is a `fixtures` directory at any depth), and a pattern ignores everything below a matching directory. A leading `!` re-includes a path matched by an earlier pattern (the last matching pattern wins), so an ignored tree can keep one file:

```text
fixtures
!fixtures/keep.env
```

`./!name` matches a literal name starting with `!`. `--exclude` still wins over a re-included path, an explicitly named file is always scanned, and `--staged` / `--since` read the file from the current directory. The MCP `scan_secrets` tool reads the same file from its root and accepts an additional `exclude` array of paths relative to it.

`scan -` reads stdin instead of a file, for piped content (`git show HEAD~1:.env | envsentinel scan -`, a pre-receive hook, or a CI step that already has the text). Findings are reported as `<stdin>`, every output format and baselines keep working, and it cannot be combined with `--staged` or `--exclude` (there is no path to select or skip). A real file named `-` is still reachable as `./-`.

`scan --staged` reads what is actually about to be committed: the index content of every added, copied, modified, or renamed file, not the working tree. An unstaged edit cannot hide a staged secret (or invent one), untracked files are ignored, and the skip list, `--exclude`, every output format, and baselines apply as usual. It is meant for a pre-commit hook, which [`envsentinel hook install`](#git-hooks) writes for you:

```bash
envsentinel hook install
```

or, by hand:

```bash
# .git/hooks/pre-commit (chmod +x)
#!/bin/sh
exec npx @kodyazicam/envsentinel scan --staged
```

Outside a git repository - or without `git` installed - it fails with a clear error instead of pretending the scan was clean.

`scan --since <ref>` covers the other half: it scans only the working-tree files that differ from a git ref, so a pull request job checks what the branch touched instead of the whole tree:

```bash
envsentinel scan --since origin/main
```

Committed, staged, and unstaged changes are all included (`git diff <ref>`), untracked and deleted files are not, and paths are reported relative to the current directory. The built-in skip list, `--exclude`, every output format, and baselines keep working. It cannot be combined with `--staged` or a positional target, and a ref that does not resolve fails with a clear error.

`scan --history` looks backwards instead: it reads every blob touched by the last `--depth` commits reachable from HEAD (default `100`, `--depth all` for the whole history) and reports each finding with the oldest scanned commit that still contains it - a short SHA in text and `--github` output, a `commit` field in `--json`, and the message in SARIF. A secret that was committed once and deleted afterwards is still found, because a green working-tree scan is not "no secrets in git". The built-in skip list, `--exclude`, `.envsentinelignore`, `--entropy`, baselines, and every output format apply; each path and blob is read once, blobs over 5 MB are skipped, and repeated revisions of the same line collapse to one finding. It cannot be combined with a target, `--staged`, or `--since`. A shallow clone only has the commits it fetched, so fetch the full history first (`git fetch --unshallow`, or `fetch-depth: 0` with `actions/checkout`).

A known false positive can be suppressed in place, in any comment syntax: `envsentinel-ignore` on the line, `envsentinel-ignore-next-line` on its own line above, or `envsentinel-ignore-file` at the start of a line (comment punctuation is allowed; usually the top - a markdown bullet is not a comment). The markers are exact, case-sensitive words, and they stay visible in review diffs. A file that merely mentions `envsentinel-ignore-file` in prose is still scanned:

```bash
DEMO_TOKEN=not-a-real-token # envsentinel-ignore
```

Comment lines are scanned like any other line: a commented-out secret (`# OPENAI_API_KEY=...`) is still committed to git, so it is still reported. Use the ignore markers for intentional examples.

Adopting the scanner in a repository that already has known findings (or intentional fixtures) is what baselines are for: accept the current state once, then fail only on new leaks. A baseline entry stores the file, the kind, the optional key, and a SHA-256 fingerprint of the matching line - never the value - so a moved line still matches while a changed secret is reported again:

```bash
envsentinel scan --write-baseline .envsentinel-baseline.json   # once
envsentinel scan --baseline .envsentinel-baseline.json          # in CI
```

With `--baseline`, `--json` adds a `baselined` count, `--sarif` only reports new leaks, and the exit code is 1 only when something new is found.

## GitHub Action

```yaml
- uses: KodYazicam/envsentinel@main
  with:
    schema: env.schema.json
    env-file: .env
    scan: true
    strict: false
    strict-file: false
```

The action builds this repository (no npm registry) and runs `check` (then `scan` unless you set `scan: false`). Every input is optional:

| Input | Default | Meaning |
| --- | --- | --- |
| `schema` | auto | `check --schema`; when omitted, `env.schema.json` then `envsentinel.schema.json` are tried |
| `env-file` | `.env` | Env file passed to `check --env` |
| `scan` | `true` | Also run `scan .` |
| `strict` | `false` | `check --strict` |
| `strict-file` | `false` | `check --strict-file` |
| `expand` | `false` | `check --expand` (resolve `$NAME` / `${NAME}` references first) |
| `workspace` | `false` | `check --workspace` in every package of `envsentinel.workspace.json` |
| `annotations` | `false` | Pass `--github` to check and scan, so problems show inline on the pull request diff |
| `exclude` | empty | Newline-separated paths for `scan --exclude` |
| `baseline` | empty | `scan --baseline <file>`, so only findings not in the baseline fail |
| `entropy` | `false` | `scan --entropy` (also flag high-entropy values assigned to credential-like keys, and passwords embedded in URLs) |
| `since` | empty | `scan --since <ref>` (only files changed since a git ref; the whole tree is scanned otherwise) |
| `history` | `false` | `scan --history` (the checkout needs the full history: `fetch-depth: 0`) |
| `history-depth` | empty | `scan --depth <n\|all>` together with `history` |

```yaml
- uses: KodYazicam/envsentinel@main
  with:
    annotations: true            # ::error / ::warning on the PR diff
    baseline: .envsentinel-baseline.json
    exclude: |
      fixtures
      generated
```

With `annotations: true` the action prints only workflow commands (no human summary), exactly like the CLI's `--github`.

## CI

```yaml
- run: npx @kodyazicam/envsentinel check --strict-file
- run: npx @kodyazicam/envsentinel scan .
- run: npx @kodyazicam/envsentinel diff
- run: npx @kodyazicam/envsentinel example --check
- run: npx @kodyazicam/envsentinel types --check -o src/env.d.ts
```

Fail the job on missing production secrets; keep `.env.example` committed and `.env` gitignored.

## Git hooks

Stop a secret before it is committed: `hook install` writes the `scan --staged` pre-commit hook for you.

```bash
envsentinel hook install     # create or update the pre-commit hook
envsentinel hook status      # where it is and whether it is installed
envsentinel hook uninstall   # remove only the envsentinel block
```

The hook goes into the hooks directory git actually uses, so `core.hooksPath` (husky, lefthook, a shared hooks repo) is honoured. In a hook, `node_modules/.bin` is not on `PATH`, so the installed block prefers `node_modules/.bin/envsentinel` and falls back to a global `envsentinel`; when neither exists it fails the commit with a clear message instead of passing silently. An existing `pre-commit` is kept: the block is appended between `# >>> envsentinel pre-commit >>>` and `# <<< envsentinel pre-commit <<<` markers, `install` is idempotent, and `uninstall` removes exactly that block (deleting the file when nothing else is left).

## Library

```ts
import { readFileSync } from "node:fs";
import { validateEnv, parseEnv, parseSchema, scanText, typesFromSchema, exampleFromSchema, expandEnv } from "@kodyazicam/envsentinel";
import { scanTextWithFingerprints, baselineFromLeaks, applyBaseline, loadBaseline } from "@kodyazicam/envsentinel";
// after: npm install @kodyazicam/envsentinel

const schema = parseSchema(JSON.parse(readFileSync("env.schema.json", "utf8")));
const env = parseEnv(readFileSync(".env", "utf8"));
const result = validateEnv(env, schema);
if (!result.ok) {
  for (const issue of result.issues) console.error(issue.key, issue.message);
  process.exit(1);
}

result.values.PORT; // number after coerce
```

`typesFromSchema` emits:

```ts
export interface Env {
  PORT: number;
  DATABASE_URL: string;
}
declare global {
  namespace NodeJS {
    interface ProcessEnv {
      PORT?: string;
      DATABASE_URL?: string;
    }
  }
}
```

`ProcessEnv` stays strings because `process.env` is always strings. Coerce at the boundary with `validateEnv`.

To build the MCP server programmatically:

```ts
import { createMcpServer } from "@kodyazicam/envsentinel/mcp";
const server = createMcpServer();
```

## Troubleshooting

| Symptom | Fix |
| --- | --- |
| `schema not found` | Add `env.schema.json` or `--schema path` |
| `invalid JSON` | The schema file is not valid JSON |
| `url scheme "javascript:" is not allowed` | Use `https://` or `postgres://` |
| `scan` fails on the example file | Rename to `.env.example` (skipped) or remove the fake `sk-` placeholder |
| `check` warns about extra keys | Add them to the schema, or pass `--strict` if you want that to fail |
| CI is green but `.env` is empty | You filled keys from `process.env`. Use `--strict-file` |
| Types say `PORT: number` but `process.env.PORT` is a string | Use `validateEnv` for runtime values; `ProcessEnv` is optional strings |

## FAQ

**Does it load dotenv into `process.env`?** No. It reads the file itself. Pair with `dotenv` in the app if you want both.

**Can I use it without TypeScript?** Yes. `check` / `scan` / `example` / `diff` do not need `tsc`.

**Will it print secret values?** No. `scan` prints file:line and kind only.

**Is this Zod?** No. The schema is a small JSON language. Zod is only an optional dependency of the MCP server.

**Is it on npm?** Yes: `npx @kodyazicam/envsentinel` or `npm install -g @kodyazicam/envsentinel`.

## License

Apache-2.0. See [LICENSE](./LICENSE).

Commercial use, modification, and distribution are permitted under the Apache License 2.0. Keep the license text with distributed copies.

<p align="center"><sub>Built by <a href="https://github.com/KodYazicam">KodYazicam</a></sub></p>
