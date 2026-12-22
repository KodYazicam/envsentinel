# Changelog

All notable changes to this project are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [1.18.12] - 2026-12-22

Four fixes: `init` no longer copies a credential from a comment into a
description, parsing and expansion of very large values stay linear instead
of turning quadratic, and a `url` value is no longer accepted when the URL
parser would have to strip whitespace or control characters from it. No new
commands or flags.

Related: [#292](https://github.com/KodYazicam/envsentinel/pull/292),
[#294](https://github.com/KodYazicam/envsentinel/pull/294),
[#296](https://github.com/KodYazicam/envsentinel/pull/296),
[#297](https://github.com/KodYazicam/envsentinel/pull/297).

### Fixed

- `init` no longer copies a credential from a comment into a field
  `description` when the assignment follows punctuation: URL queries
  (`# see https://example.com/?api_key=...`), braces, parentheses and quoted
  keys are recognized like whitespace-separated ones, and ordinary prose
  (`# HTTP port: 3000`) is still kept.
  ([#292](https://github.com/KodYazicam/envsentinel/pull/292), closes
  [#291](https://github.com/KodYazicam/envsentinel/issues/291))
- Parsing a quoted value collects runs as slices and joins once, so a
  multi-megabyte value is decoded in linear time instead of quadratic
  ([#294](https://github.com/KodYazicam/envsentinel/pull/294)).
- Expanding a value collects interpolation output as slices and joins once, so
  a large multi-line value no longer flattens a growing cons string
  ([#296](https://github.com/KodYazicam/envsentinel/pull/296)).
- A `url` value is rejected when the URL parser would have had to clean it up:
  leading/trailing C0 controls or spaces and embedded tabs/newlines are errors
  instead of being silently stripped while the raw string was stored. An
  interior space is still accepted because the parser percent-encodes it
  ([#297](https://github.com/KodYazicam/envsentinel/pull/297)).

## [1.18.11] - 2026-12-21

One fix to `scan`: a key that embeds a provider token split by separators is no
longer echoed in the report. No new commands or flags.

Related: [#290](https://github.com/KodYazicam/envsentinel/pull/290).

### Fixed

- A key that embeds a provider token split by its own separators is not echoed:
  `attributableKey` now re-reads every suffix that starts at a separator
  boundary (bounded by a character budget), so `PREFIX_xoxb-..._END` is dropped
  instead of being printed by every output format and persisted in a written
  baseline. Each slice of the token was letters-only or digits-only, so the
  segment guard alone kept the key.
  ([#290](https://github.com/KodYazicam/envsentinel/pull/290), closes
  [#289](https://github.com/KodYazicam/envsentinel/issues/289))

## [1.18.10] - 2026-12-21

One fix to the composite action: `history-depth` is only passed to `scan`
when `history` is enabled, and an ignored value is a warning annotation
instead of a failing step. No new commands or flags.

Related: [#288](https://github.com/KodYazicam/envsentinel/pull/288).

### Fixed

- The action's scan step added `--depth` whenever `history-depth` was set,
  even with `history: false` (the default), and the CLI rejects `--depth`
  without `--history`, so the step failed. The flag is only added with
  `--history` now, and an ignored `history-depth` emits a `::warning::`
  annotation instead of being dropped silently.
  ([#288](https://github.com/KodYazicam/envsentinel/pull/288), closes
  [#287](https://github.com/KodYazicam/envsentinel/issues/287))

## [1.18.9] - 2026-12-21

One fix to `doctor`: a tracked env file that was deleted from the working tree
is still reported. No new commands or flags.

Related: [#284](https://github.com/KodYazicam/envsentinel/pull/284).

### Fixed

- `doctor` still runs its git-hygiene check when the env file is missing from
  disk: a `.env` that is tracked by git but deleted from the working tree is
  reported as tracked instead of being reduced to a "missing `.env`" warning,
  because its values are still in the index and the history. A missing file
  that is not tracked adds no output, so a project without the file stays
  quiet. ([#284](https://github.com/KodYazicam/envsentinel/pull/284), closes
  [#283](https://github.com/KodYazicam/envsentinel/issues/283))

## [1.18.8] - 2026-12-21

Two fixes to schema metadata that could never survive a UTF-8 round trip: an
enum value or default with an unpaired surrogate is now a schema error, and a
comment is written with U+FFFD instead. No new commands or flags.

Related: [#282](https://github.com/KodYazicam/envsentinel/pull/282).

### Fixed

- An enum `values[i]` or a `default` containing an unpaired surrogate is a
  schema error: it cannot be written to a UTF-8 env file (it becomes U+FFFD),
  so the example generated from it was rejected by `check` after reading it
  back, and `example --check` never matched.
  ([#282](https://github.com/KodYazicam/envsentinel/pull/282), closes
  [#281](https://github.com/KodYazicam/envsentinel/issues/281))
- Generated comment text (a field description or the schema name) writes an
  unpaired surrogate as U+FFFD, the character that lands on disk, so
  `example --check` and `types --check` no longer stay stale forever.
  ([#282](https://github.com/KodYazicam/envsentinel/pull/282), closes
  [#281](https://github.com/KodYazicam/envsentinel/issues/281))

## [1.18.7] - 2026-12-21

Four fixes to the git-backed scan modes and the generated-output guard: the
built-in skip list now applies to paths reported by git, a typechange from a
symlink to a regular file is scanned, a symlinked cwd no longer breaks ignore
and exclude matching, and an output symlink chain that cannot be resolved is
refused. No new commands or flags.

Related: [#280](https://github.com/KodYazicam/envsentinel/pull/280).

### Fixed

- `scan --staged`, `scan --since` and `scan --history` apply the built-in skip
  list to paths reported by git, so a file under `node_modules`, `dist` or
  another skipped directory is in scope exactly when `scan .` would read it.
  ([#280](https://github.com/KodYazicam/envsentinel/pull/280), closes
  [#276](https://github.com/KodYazicam/envsentinel/issues/276))
- `scan --staged` and `scan --since` keep typechanged paths (`ACMRT`): a
  symlink replaced by a regular file adds content that has to be scanned.
  ([#280](https://github.com/KodYazicam/envsentinel/pull/280), closes
  [#277](https://github.com/KodYazicam/envsentinel/issues/277))
- `scan --since` reports paths in the caller's spelling (git's
  `--show-prefix`), so `.envsentinelignore` and `--exclude` still match when
  the cwd is a symlink.
  ([#280](https://github.com/KodYazicam/envsentinel/pull/280), closes
  [#278](https://github.com/KodYazicam/envsentinel/issues/278))
- A generated output path whose symlink chain is longer than the resolver cap
  is refused instead of being written through unresolved: the chain could
  otherwise land on an env file or a hardlinked file that the guard never
  saw.
  ([#280](https://github.com/KodYazicam/envsentinel/pull/280), closes
  [#279](https://github.com/KodYazicam/envsentinel/issues/279))

## [1.18.6] - 2026-12-20

Five fixes from a full audit: a multi-line quoted value keeps its trailing
whitespace, expanding a long reference chain is linear instead of quadratic,
and the scanner detects OpenAI admin keys, stays linear on a crafted
JWT-shaped line, and does not echo a separator-split token as a key. No new
commands or flags.

Related: [#275](https://github.com/KodYazicam/envsentinel/pull/275).

### Fixed

- A multi-line quoted value keeps the trailing spaces or tab of its first
  line: the line was trimmed before the quote was even seen, and the value
  trimmed again. Only the start of a line is trimmed now, and the end of a
  value only when it is unquoted.
  ([#275](https://github.com/KodYazicam/envsentinel/pull/275), closes
  [#271](https://github.com/KodYazicam/envsentinel/issues/271))
- Expanding references in a long chain is linear: a key cut by the depth
  limit is retried when the key where its walk stopped resolves, not on every
  pass (a 1000-key chain went from 1.6M property reads to 70k, with the same
  result).
  ([#275](https://github.com/KodYazicam/envsentinel/pull/275), closes
  [#270](https://github.com/KodYazicam/envsentinel/issues/270))
- `scan` detects OpenAI admin keys (`sk-admin-...`), which the existing
  `sk-` patterns missed across the hyphen.
  ([#275](https://github.com/KodYazicam/envsentinel/pull/275), closes
  [#274](https://github.com/KodYazicam/envsentinel/issues/274))
- `scan` stays linear on a crafted JWT-shaped line: a token character before
  `eyJ` no longer restarts an attempt that consumed the rest of the line.
  ([#275](https://github.com/KodYazicam/envsentinel/pull/275), closes
  [#273](https://github.com/KodYazicam/envsentinel/issues/273))
- `scan` does not echo a key that is itself a token split by separators: a
  segment that is long, mixed case, and carries a digit counts as a token
  slice, and provider patterns are tried on each segment too.
  ([#275](https://github.com/KodYazicam/envsentinel/pull/275), closes
  [#272](https://github.com/KodYazicam/envsentinel/issues/272))

## [1.18.5] - 2026-12-20

Three correctness fixes: a secret is no longer echoed as a variable name, JSON
Schema import keeps numeric enum bounds and `$ref` siblings, and a workspace
output path must stay inside its package. No new commands or flags.

Related: [#266](https://github.com/KodYazicam/envsentinel/pull/266),
[#267](https://github.com/KodYazicam/envsentinel/pull/267),
[#269](https://github.com/KodYazicam/envsentinel/pull/269).

### Fixed

- `scan` no longer reports a variable name that is itself a secret. A map keyed
  by a token (`{"sk-...": "v"}`) made every output format echo it - the human
  report, `--json`, `--github`, SARIF, `doctor --scan`, the MCP tool - and
  `--write-baseline` persisted it. A key is kept only when no provider pattern
  matches it and no segment of it looks random.
  ([#267](https://github.com/KodYazicam/envsentinel/pull/267), closes
  [#264](https://github.com/KodYazicam/envsentinel/issues/264))
- JSON Schema import applies `minimum` / `maximum` to the numeric members of an
  `enum` instead of dropping the bounds when `enum` is present.
  ([#266](https://github.com/KodYazicam/envsentinel/pull/266), closes
  [#263](https://github.com/KodYazicam/envsentinel/issues/263))
- JSON Schema import merges a root `$ref` with its sibling `properties` and
  `required` (and rejects a property both define differently) instead of
  losing the target's fields.
  ([#266](https://github.com/KodYazicam/envsentinel/pull/266), closes
  [#265](https://github.com/KodYazicam/envsentinel/issues/265))
- `example` / `types --workspace` refuse an `-o` path that is absolute or leaves
  the package: a shared path was written once per package and only the last
  one survived.
  ([#269](https://github.com/KodYazicam/envsentinel/pull/269), closes
  [#268](https://github.com/KodYazicam/envsentinel/issues/268))

## [1.18.4] - 2026-12-20

A sampler fix: a repeat's shortest count no longer uses up the whole sample
budget. No new commands or flags.

Related: [#262](https://github.com/KodYazicam/envsentinel/pull/262).

### Fixed

- `example` can generate a value that needs a longer repetition when the
  shortest one alone fills the sampler limit: the limit is shared across
  repeat counts, and each count tries the child samples closest to
  `minLength / count` first.
  ([#262](https://github.com/KodYazicam/envsentinel/pull/262), closes
  [#261](https://github.com/KodYazicam/envsentinel/issues/261))

## [1.18.3] - 2026-12-20

A correctness patch for generated examples: the pattern sampler no longer
returns a string with an unpaired surrogate. No new commands or flags.

Related: [#260](https://github.com/KodYazicam/envsentinel/pull/260).

### Fixed

- `example` no longer writes an unpaired surrogate for an astral character.
  A character class holding one (`[😀]`) was sampled as its two UTF-16
  halves, and padding to `minLength` repeated the last code unit; the written
  file held U+FFFD, so `check` rejected it and `example --check` stayed stale
  forever. Literals are read as whole code points, padding uses the last code
  point, and a candidate that is not well formed is discarded.
  ([#260](https://github.com/KodYazicam/envsentinel/pull/260), closes
  [#259](https://github.com/KodYazicam/envsentinel/issues/259))

## [1.18.2] - 2026-12-20

A correctness patch for length bounds: `minLength` / `maxLength` count
characters (Unicode code points), not UTF-16 code units. No new commands or
flags.

Related: [#258](https://github.com/KodYazicam/envsentinel/pull/258).

### Fixed

- A value with an astral character (an emoji) no longer passes a `minLength`
  it does not reach or fails a `maxLength` it satisfies: length bounds count
  characters, as JSON Schema defines string length, in validation, the JSON
  Schema enum filter, and example generation.
  ([#258](https://github.com/KodYazicam/envsentinel/pull/258), closes
  [#257](https://github.com/KodYazicam/envsentinel/issues/257))

## [1.18.1] - 2026-12-20

A consistency patch for JSON Schema import: an invalid `pattern` is an error
on every property, including an enum. No new commands or flags.

Related: [#256](https://github.com/KodYazicam/envsentinel/pull/256).

### Fixed

- Importing a JSON Schema property whose `pattern` is not a valid regular
  expression now fails with `invalid "pattern"` instead of silently dropping
  the assertion when the property is an enum: the enum branch consumed the
  pattern into its values and cleared it, so the broken expression never
  reached validation.
  ([#256](https://github.com/KodYazicam/envsentinel/pull/256), closes
  [#255](https://github.com/KodYazicam/envsentinel/issues/255))

## [1.18.0] - 2026-12-20

A detection minor for the opt-in entropy heuristic: a password embedded in a
URL value is reported. No new commands or flags.

Related: [#254 - feat(scan): detect credentials embedded in URL values](https://github.com/KodYazicam/envsentinel/pull/254).

### Added

- `scan --entropy` reports a URL value that carries its own password
  (`postgres://user:password@host/db`, `redis://:password@host`) as
  `url-credentials`, whatever the key is called: the value itself is the
  credential, and the URL structure keeps the whole-value entropy below the
  threshold the key heuristic needs (`DSN=...` was missed too). The password
  is read with the URL parser (one containing `@` is read whole) and
  percent-decoded; short passwords, placeholders and template references,
  and user-name-only URLs (`https://git@github.com/...`) stay quiet, and a
  line already matched by a provider pattern is not reported twice.
  ([#254](https://github.com/KodYazicam/envsentinel/pull/254), closes
  [#253](https://github.com/KodYazicam/envsentinel/issues/253))

## [1.17.11] - 2026-12-20

A hardening patch for the secret scanner: PEM block fingerprints are bounded,
so a crafted file cannot make a scan quadratic. No new commands or flags.

Related: [#252](https://github.com/KodYazicam/envsentinel/pull/252).

### Fixed

- The scanner no longer hashes the same long PEM suffix once per BEGIN header:
  a scan-wide hash budget keeps whole-block fingerprints for real keys and
  falls back to the line fingerprint once it is spent, so a file with thousands
  of headers before one END stays fast.
  ([#252](https://github.com/KodYazicam/envsentinel/pull/252), closes
  [#251](https://github.com/KodYazicam/envsentinel/issues/251))

## [1.17.10] - 2026-12-20

A correctness patch for baseline fingerprints: a one-line PEM private key is
hashed on its own line. No new commands or flags.

Related: [#250](https://github.com/KodYazicam/envsentinel/pull/250).

### Fixed

- `scan --baseline` no longer re-reports an unchanged PEM private key that
  begins and ends on the same line when a later key in the file changes: the
  fingerprint of a complete one-line block is the line itself instead of the
  span up to the next END marker.
  ([#250](https://github.com/KodYazicam/envsentinel/pull/250), closes
  [#249](https://github.com/KodYazicam/envsentinel/issues/249))

## [1.17.9] - 2026-12-20

A consistency patch for the MCP server: `validate_env` reports the same
assignment lines as `check --json`. No new commands or flags.

Related: [#248](https://github.com/KodYazicam/envsentinel/pull/248).

### Fixed

- The MCP `validate_env` tool now attributes an issue to the line of its
  assignment, like `check --json`: a validation error, a duplicate
  assignment (the last one wins), and an `expand` warning carry the `line`
  its output schema already declared.
  ([#248](https://github.com/KodYazicam/envsentinel/pull/248), closes
  [#247](https://github.com/KodYazicam/envsentinel/issues/247))

## [1.17.8] - 2026-12-19

A correctness patch for pattern sampling: every alternative gets a share of
the sample budget. No new commands or flags.

Related: [#246](https://github.com/KodYazicam/envsentinel/pull/246).

### Fixed

- `patternSamples` no longer lets the first alternative of a pattern consume
  the whole sample budget: each option gets a share of what is left, so a
  later branch is still tried when the first one only produces samples the
  real RegExp rejects. `example` now generates a placeholder for
  `^(.*a+a$[ab]|zzz)$` instead of reporting "cannot generate an example
  value". ([#246](https://github.com/KodYazicam/envsentinel/pull/246), closes
  [#245](https://github.com/KodYazicam/envsentinel/issues/245))

## [1.17.7] - 2026-12-19

A correctness patch for example generation: the pattern sampler pads a short
sample when the regex is unanchored. No new commands or flags.

Related: [#244](https://github.com/KodYazicam/envsentinel/pull/244).

### Fixed

- `example` no longer gives up on a satisfiable pattern that is unanchored on
  one side: `patternSamples` tries padded variants of a short sample and keeps
  only what the real RegExp accepts, so `^https?://` with `minLength: 9` (or
  `abc$` with `minLength: 5`) produces a placeholder instead of "cannot
  generate an example value".
  ([#244](https://github.com/KodYazicam/envsentinel/pull/244), closes
  [#243](https://github.com/KodYazicam/envsentinel/issues/243))

## [1.17.6] - 2026-12-19

A correctness patch for sequence pattern sampling, reference expansion, path
detection in the entropy heuristic, JSON Schema integer import, and
non-blocking stdin. No new commands or flags.

Related: [#242](https://github.com/KodYazicam/envsentinel/pull/242).

### Fixed

- The pattern sampler shares one length budget across a sequence, so
  `[a-z]+-[0-9]+` bounded to 200 characters produces a 200-character witness
  instead of none, and `example` no longer errors on it.
  ([#242](https://github.com/KodYazicam/envsentinel/pull/242), closes
  [#236](https://github.com/KodYazicam/envsentinel/issues/236))
- Reference expansion pairs a backslash escape before deciding what it
  escapes, like brace matching already did: `\\` is one literal backslash, so
  `${M:-\\${B}}` expands `B` (`\bee`) instead of leaving `\${B}`.
  ([#242](https://github.com/KodYazicam/envsentinel/pull/242), closes
  [#237](https://github.com/KodYazicam/envsentinel/issues/237))
- Keys are resolved from a canonical order rather than file order, so a value
  truncated by a reference cycle expands the same way whatever the line order.
  ([#242](https://github.com/KodYazicam/envsentinel/pull/242), closes
  [#238](https://github.com/KodYazicam/envsentinel/issues/238))
- The entropy heuristic recognizes bare relative paths and UNC paths as file
  references, while a random token that merely contains a slash is still
  reported.
  ([#242](https://github.com/KodYazicam/envsentinel/pull/242), closes
  [#239](https://github.com/KodYazicam/envsentinel/issues/239))
- JSON Schema `type: "integer"` imports as a `number` field with the new
  `integer: true` marker; a fractional value is rejected by `check`, and
  example generation stays whole and inside the numeric bounds. The native
  schema language accepts the flag too.
  ([#242](https://github.com/KodYazicam/envsentinel/pull/242), closes
  [#240](https://github.com/KodYazicam/envsentinel/issues/240))
- `scan -` reads stdin in chunks and retries `EAGAIN`/`EWOULDBLOCK` (and
  `EINTR`) instead of failing when the inherited descriptor is a non-blocking
  pipe.
  ([#242](https://github.com/KodYazicam/envsentinel/pull/242), closes
  [#241](https://github.com/KodYazicam/envsentinel/issues/241))

## [1.17.5] - 2026-12-19

A correctness patch for JSON Schema import, scanner directives and PEM
baselines, the pattern sampler, and `example`. No new commands or flags.

Related: [#235](https://github.com/KodYazicam/envsentinel/pull/235).

### Fixed

- A JSON parse error no longer echoes V8's truncated input snippet, which could
  contain secret-looking defaults from the schema or workspace file.
  ([#235](https://github.com/KodYazicam/envsentinel/pull/235), closes
  [#227](https://github.com/KodYazicam/envsentinel/issues/227))
- JSON Schema import applies `enum` and `const` together, and a mixed-type enum
  member (`[1, "1"]`) is no longer dropped when a string keyword rejects its
  string twin.
  ([#235](https://github.com/KodYazicam/envsentinel/pull/235), closes
  [#228](https://github.com/KodYazicam/envsentinel/issues/228),
  [#229](https://github.com/KodYazicam/envsentinel/issues/229))
- `$dynamicRef` and `$recursiveRef` are rejected with a clear error instead of
  being silently ignored.
  ([#235](https://github.com/KodYazicam/envsentinel/pull/235), closes
  [#230](https://github.com/KodYazicam/envsentinel/issues/230))
- A PEM private-key baseline entry hashes the whole block, however long it is:
  a rotated key is no longer suppressed forever once the block passes 512 lines.
  ([#235](https://github.com/KodYazicam/envsentinel/pull/235), closes
  [#232](https://github.com/KodYazicam/envsentinel/issues/232))
- `envsentinel-ignore-next-line` no longer hides a secret on the marker line
  itself, and stacked markers keep pointing at the line after them.
  ([#235](https://github.com/KodYazicam/envsentinel/pull/235), closes
  [#231](https://github.com/KodYazicam/envsentinel/issues/231))
- Pattern sampling retries at the hard ceiling when the default budget is too
  short (`^[a-z]{300}$`), so `example` no longer gives up on a satisfiable
  pattern.
  ([#235](https://github.com/KodYazicam/envsentinel/pull/235), closes
  [#234](https://github.com/KodYazicam/envsentinel/issues/234))
- `sqlite://` URL samples are completed with a path, so `example` accepts them.
  ([#235](https://github.com/KodYazicam/envsentinel/pull/235), closes
  [#233](https://github.com/KodYazicam/envsentinel/issues/233))

## [1.17.4] - 2026-12-19

A patch for `doctor` git hygiene on custom env file names, the optionality of
an empty-default field in the generated types, and the output-path guard. No
new commands or flags.

Related: [#224](https://github.com/KodYazicam/envsentinel/pull/224).

### Fixed

- `doctor --env prod.env` checks whether the env file is tracked or ignored by
  git, like it already did for `.env`: only the committed templates
  (`.env.example`, `.env.sample`, `.env.template`) are exempt.
  ([#224](https://github.com/KodYazicam/envsentinel/pull/224), closes
  [#223](https://github.com/KodYazicam/envsentinel/issues/223))
- `types` keeps an optional field with an empty `default` optional
  (`OPT?: string`): `check` treats an empty value as missing, so the empty
  default never produced a value and the non-optional type promised one that
  never exists.
  ([#224](https://github.com/KodYazicam/envsentinel/pull/224), closes
  [#221](https://github.com/KodYazicam/envsentinel/issues/221))
- An output path that is a directory is reported as a directory instead of
  "hardlinked to another file" for `example`, `types`, `scan
  --write-baseline`, and `init`: a directory always has at least two links
  (`.` and `..`), so the hardlink guard now applies to regular files only.
  ([#224](https://github.com/KodYazicam/envsentinel/pull/224), closes
  [#222](https://github.com/KodYazicam/envsentinel/issues/222))

## [1.17.3] - 2026-12-19

A correctness patch for the pattern sampler and JSON Schema import, plus
hardening for the CLI, `scan --history` parsing, and baselines. No new
commands or flags.

Related: [#219](https://github.com/KodYazicam/envsentinel/pull/219), [#220](https://github.com/KodYazicam/envsentinel/pull/220).

### Fixed

- A command name that is an inherited `Object` member (`constructor`,
  `toString`, `__proto__`) is reported as an unknown command instead of
  throwing an internal TypeError.
  ([#219](https://github.com/KodYazicam/envsentinel/pull/219), closes
  [#218](https://github.com/KodYazicam/envsentinel/issues/218))
- Baseline entries match across path separators, so a baseline written on
  Windows still suppresses findings on Linux CI.
  ([#219](https://github.com/KodYazicam/envsentinel/pull/219), closes
  [#216](https://github.com/KodYazicam/envsentinel/issues/216))
- `parseBatchOutput` skips the payload of a non-blob `cat-file --batch`
  record instead of reading it as the next record's header.
  ([#219](https://github.com/KodYazicam/envsentinel/pull/219), closes
  [#217](https://github.com/KodYazicam/envsentinel/issues/217))
- A negated character class that excludes a class escape (`[^\w]`, `[^\S]`)
  now yields samples: candidates are filtered with the real class RegExp.
  ([#220](https://github.com/KodYazicam/envsentinel/pull/220), closes
  [#211](https://github.com/KodYazicam/envsentinel/issues/211))
- Repeat sampling tries every child sample, shortest first, and keeps the
  zero repetition, so `(aaaa|bbbb|cccc|dd){2}` and `(?:a{10})?` can be
  sampled within the length budget.
  ([#220](https://github.com/KodYazicam/envsentinel/pull/220), closes
  [#212](https://github.com/KodYazicam/envsentinel/issues/212))
- A `$ref` fragment that is neither `#` nor a JSON pointer (`#port`) is
  rejected with a clear message instead of silently resolving to the
  document root.
  ([#220](https://github.com/KodYazicam/envsentinel/pull/220), closes
  [#213](https://github.com/KodYazicam/envsentinel/issues/213))
- Mixed-type enum members de-duplicate after stringification (`[1, "1"]`
  imports as one `"1"`), and `minLength`/`maxLength`/`pattern` filter the
  string members only: a number member like `1` stays settable.
  ([#220](https://github.com/KodYazicam/envsentinel/pull/220), closes
  [#214](https://github.com/KodYazicam/envsentinel/issues/214))
- A pattern-derived sample is completed for the field type (`^rediss://`
  gains a host, `^[a-z]+@corp\.` gains a domain), so `example` no longer
  fails a field that `check` accepts.
  ([#220](https://github.com/KodYazicam/envsentinel/pull/220), closes
  [#215](https://github.com/KodYazicam/envsentinel/issues/215))

## [1.17.2] - 2026-12-19

A hardening patch for `init`, `scan`, `expand`, the glob matcher, and the CLI.
No new commands or flags.

Related: [#202](https://github.com/KodYazicam/envsentinel/pull/202), [#203](https://github.com/KodYazicam/envsentinel/pull/203), [#204](https://github.com/KodYazicam/envsentinel/pull/204), [#205](https://github.com/KodYazicam/envsentinel/pull/205), [#206](https://github.com/KodYazicam/envsentinel/pull/206), [#207](https://github.com/KodYazicam/envsentinel/pull/207), [#208](https://github.com/KodYazicam/envsentinel/pull/208), [#209](https://github.com/KodYazicam/envsentinel/pull/209), [#210](https://github.com/KodYazicam/envsentinel/pull/210).

### Fixed

- `init` no longer copies a credential from a comment into the committed
  `env.schema.json`: a dotted or dashed assignment key (`db.password=...`),
  a `key: value` pair hidden inside an earlier one (`note: password: ...`),
  and a secret followed by a scan marker are all dropped.
  ([#202](https://github.com/KodYazicam/envsentinel/pull/202), closes
  [#193](https://github.com/KodYazicam/envsentinel/issues/193))
- A PEM private key is fingerprinted by its whole block instead of its BEGIN
  header, so a baseline no longer suppresses a new or rotated key.
  ([#203](https://github.com/KodYazicam/envsentinel/pull/203), closes
  [#194](https://github.com/KodYazicam/envsentinel/issues/194))
- Generated output (`example`, `types`, `scan --write-baseline`, `init`) is
  refused when the output path is a hardlink or a dangling symlink to an env
  file, instead of replacing it.
  ([#204](https://github.com/KodYazicam/envsentinel/pull/204), closes
  [#195](https://github.com/KodYazicam/envsentinel/issues/195))
- `scan --staged` skips non-scannable and oversized staged blobs before
  reading them, so a large staged binary no longer aborts the hook with
  `ENOBUFS`.
  ([#205](https://github.com/KodYazicam/envsentinel/pull/205), closes
  [#196](https://github.com/KodYazicam/envsentinel/issues/196))
- `scan --since` skips changed paths that are not regular files: a symlink is
  no longer followed out of the repository and a FIFO cannot hang the scan.
  ([#206](https://github.com/KodYazicam/envsentinel/pull/206), closes
  [#197](https://github.com/KodYazicam/envsentinel/issues/197))
- `check --fix` refuses to append defaults when the env file ends inside an
  unterminated quoted value, instead of writing them into that value and
  turning a passing project into a failing one.
  ([#207](https://github.com/KodYazicam/envsentinel/pull/207), closes
  [#198](https://github.com/KodYazicam/envsentinel/issues/198))
- `--expand` no longer lets key order change the result at the depth limit: a
  cut resolution is retried instead of being cached as empty, so a literal
  value is never erased.
  ([#208](https://github.com/KodYazicam/envsentinel/pull/208), closes
  [#199](https://github.com/KodYazicam/envsentinel/issues/199))
- The segment globber lets a wildcard match a literal `*` in a file or
  package name.
  ([#209](https://github.com/KodYazicam/envsentinel/pull/209), closes
  [#200](https://github.com/KodYazicam/envsentinel/issues/200))
- A markdown bullet that documents `envsentinel-ignore-file` no longer exempts
  the whole file from scanning.
  ([#210](https://github.com/KodYazicam/envsentinel/pull/210), closes
  [#201](https://github.com/KodYazicam/envsentinel/issues/201))

## [1.17.1] - 2026-12-19

A correctness patch for `example`. No change for ordinary patterns.

Related: [#192 - fix(pattern): bound repeats by the length budget, not a fixed 64](https://github.com/KodYazicam/envsentinel/pull/192).

### Fixed

- A pattern whose repeat minimum is over 64 (`^[a-f0-9]{70,}$`) is now
  sampled up to the field's length budget instead of being capped at 64 and
  dropped, so `example` no longer asks for a `default` when a valid value
  exists.
  ([#192](https://github.com/KodYazicam/envsentinel/pull/192), closes
  [#191](https://github.com/KodYazicam/envsentinel/issues/191))

## [1.17.0] - 2026-12-19

A detection minor. JWT bearer tokens are now a scanned secret shape.

Related: [#190 - feat(scan): detect JWT bearer tokens](https://github.com/KodYazicam/envsentinel/pull/190).

### Added

- `scan` reports a JWT (`header.payload.signature`, base64url - a Bearer
  token, a Supabase key, a session token) as `jwt`. The header of a JWT is a
  JSON object, so it always starts `eyJ`; each segment must be long enough
  that ordinary prose does not match. `init` drops a JWT comment from a
  schema description for free, since it already discards any comment the
  scanner flags.
  ([#190](https://github.com/KodYazicam/envsentinel/pull/190), closes
  [#189](https://github.com/KodYazicam/envsentinel/issues/189))

## [1.16.5] - 2026-12-19

A hardening patch for `init`. No change for ordinary comments.

Related: [#188 - fix(init): check every key: value pair in a comment](https://github.com/KodYazicam/envsentinel/pull/188).

### Fixed

- A credential-style `key: value` pair is now found anywhere in a comment
  block, not only when it is the first pair: `# notes: see token: hunter2`
  is dropped like `# token: hunter2 notes: see`, so the schema description
  no longer depends on word order.
  ([#188](https://github.com/KodYazicam/envsentinel/pull/188), closes
  [#187](https://github.com/KodYazicam/envsentinel/issues/187))

## [1.16.4] - 2026-12-19

A correctness patch for `--expand`. No change for ordinary references.

Related: [#186 - fix(expand): do not count an escaped dollar as opening a nested reference](https://github.com/KodYazicam/envsentinel/pull/186).

### Fixed

- An escaped dollar (`\${`) is literal text, so its brace no longer opens a
  nested reference: `${A:-\${B}` expands the outer reference with the default
  word `${B`, like a shell, instead of staying literal.
  ([#186](https://github.com/KodYazicam/envsentinel/pull/186), closes
  [#185](https://github.com/KodYazicam/envsentinel/issues/185))

## [1.16.3] - 2026-12-19

A security patch for `init`. No change for ordinary comments.

Related: [#184 - fix(init): treat Authorization comments as credentials](https://github.com/KodYazicam/envsentinel/pull/184).

### Fixed

- An `Authorization: ...` (or `Proxy-Authorization: ...`) comment line is no
  longer copied into `env.schema.json` as a field description: the credential
  word list did not know `AUTHORIZATION`, so a bearer token written in a
  comment could be committed with the schema. An `AUTHORIZATION` field is also
  marked `"secret": true`.
  ([#184](https://github.com/KodYazicam/envsentinel/pull/184), closes
  [#183](https://github.com/KodYazicam/envsentinel/issues/183))

## [1.16.2] - 2026-12-19

A hardening patch for wildcard matching. No behavior change for ordinary patterns.

Related: [#182 - fix(glob): match wildcards without a backtracking regex](https://github.com/KodYazicam/envsentinel/pull/182).

### Fixed

- Wildcard matching (`*` in `.envsentinelignore` patterns and
  `envsentinel.workspace.json` package patterns) no longer compiles the
  pattern to a regular expression: a pattern with many stars and a name that
  almost matched took exponential time and could hang `scan`, `doctor --scan`,
  or an MCP `scan_secrets` call. The two-pointer matcher keeps the same
  semantics (`*` matches inside one path segment, never across `/`).
  ([#182](https://github.com/KodYazicam/envsentinel/pull/182), closes
  [#181](https://github.com/KodYazicam/envsentinel/issues/181))

## [1.16.1] - 2026-12-19

A robustness patch for `--expand`. No behavior change for real env files.

Related: [#180 - fix(expand): bound nested default words by the depth limit](https://github.com/KodYazicam/envsentinel/pull/180).

### Fixed

- A default word (`${NAME:-word}` / `${NAME-word}`) counts as an expansion
  level: a chain of nested defaults stops at the depth limit with the usual
  warning instead of overflowing the call stack.
  ([#180](https://github.com/KodYazicam/envsentinel/pull/180), closes
  [#179](https://github.com/KodYazicam/envsentinel/issues/179))

## [1.16.0] - 2026-12-18

A hook-management feature minor. The pre-commit secret scan is installed
with one command instead of a hand-edited hook.

Related: [#178 - feat(hook): install the pre-commit secret scan](https://github.com/KodYazicam/envsentinel/pull/178).

### Added

- `envsentinel hook [install | uninstall | status]` manages the pre-commit
  secret scan: it writes a marked block into the hook git actually runs
  (`core.hooksPath` honoured), keeps an existing hook's lines, prefers
  `node_modules/.bin/envsentinel` over a global binary, and is idempotent;
  `uninstall` removes only the block, and `status` reports the path and state.
  ([#178](https://github.com/KodYazicam/envsentinel/pull/178), closes
  [#177](https://github.com/KodYazicam/envsentinel/issues/177))

## [1.15.1] - 2026-12-18

A security-hardening patch. Both open code-scanning alerts are fixed, with
no behavior change on real input.

Related: [#176 - fix(security): clear the two open CodeQL alerts](https://github.com/KodYazicam/envsentinel/pull/176).

### Fixed

- Structured assignments (`key: value`, `key = value`, quoted keys,
  `- key: value`) are parsed without a backtracking regex: the key is matched
  by a simple anchored pattern and the separator is found with a linear scan,
  so a long non-matching line can no longer make the scanner do polynomial
  work (`js/polynomial-redos` on `src/scan.ts`).
  ([#176](https://github.com/KodYazicam/envsentinel/pull/176), closes
  [#175](https://github.com/KodYazicam/envsentinel/issues/175))
- `isJsonSchema` compares the `$schema` hostname instead of a substring, so
  `https://example.com/json-schema.org` is no longer read as a JSON Schema
  dialect URI (`js/incomplete-url-substring-sanitization` on
  `src/json-schema.ts`).
  ([#176](https://github.com/KodYazicam/envsentinel/pull/176), closes
  [#175](https://github.com/KodYazicam/envsentinel/issues/175))

## [1.15.0] - 2026-12-18

An MCP feature minor. The MCP server gains the same one-command health check
as the CLI.

Related: [#174 - feat(mcp): expose doctor as an MCP tool](https://github.com/KodYazicam/envsentinel/pull/174).

### Added

- The MCP server exposes a read-only `doctor` tool: the CLI's project health
  check (schema, env file, validation, git hygiene, generated example/types,
  and an optional secret scan) in one call, with `root`, `schema`, `env`,
  `example`, `types`, `scan`, and `strict` inputs. It returns the same
  `{ ok, checks }` report as `doctor --json` - per-check `id`, `status`
  (`ok` / `warn` / `error` / `skipped`), message, and next-step details - and
  never an env value. Every check stays independent, so one broken file still
  produces a full report.
  ([#174](https://github.com/KodYazicam/envsentinel/pull/174), closes
  [#173](https://github.com/KodYazicam/envsentinel/issues/173))

## [1.14.0] - 2026-12-17

A validation feature minor. `check` can resolve variable references before
validating, on the CLI, in the MCP server, and in the GitHub Action.

Related: [#172 - feat(check): expand ${VAR} references in env values](https://github.com/KodYazicam/envsentinel/pull/172).

### Added

- `check --expand` resolves `$NAME` / `${NAME}` references (also
  `${NAME:-default}` / `${NAME-default}`, nested defaults, and a
  backslash-escaped dollar) before validating, against the env file and,
  unless `--strict-file`, `process.env`. A reference to the key being
  expanded reads the fallback or default instead of its own assignment, so
  `PORT=${PORT:-3000}` works. An undefined, circular, or too-deep reference
  is a warning that expands to empty, and no diagnostic ever carries a
  value. The MCP `validate_env` tool takes `expand`, the GitHub Action takes
  an `expand` input, and `expandEnv` is exported from the library.
  ([#172](https://github.com/KodYazicam/envsentinel/pull/172), closes
  [#171](https://github.com/KodYazicam/envsentinel/issues/171))

## [1.13.0] - 2026-12-17

A parsing, schema, and scanning minor. The parser accepts CR-only line endings and reports lines it cannot read, `init` refuses to overwrite the env file it read, the schema language gains numeric and length bounds, and secret scanning covers Grafana, Doppler, and Terraform Cloud tokens plus broader private-key blocks.

Related: [#155 - fix(parse): accept CR-only line endings](https://github.com/KodYazicam/envsentinel/pull/155), [#156 - fix(init): never overwrite the source env file](https://github.com/KodYazicam/envsentinel/pull/156), [#157 - feat(check): warn on lines the env parser cannot read](https://github.com/KodYazicam/envsentinel/pull/157), [#158 - feat(schema): min/max and minLength/maxLength field constraints](https://github.com/KodYazicam/envsentinel/pull/158), [#160 - feat(scan): detect Grafana, Doppler, and Terraform Cloud tokens](https://github.com/KodYazicam/envsentinel/pull/160).

### Added

- `min` / `max` and `minLength` / `maxLength` field constraints in the schema
  language: `min` / `max` are inclusive numeric bounds on number fields, while
  `minLength` / `maxLength` bound the raw value string of textual fields
  (string, url, email, enum, json); both are rejected on the wrong field type.
  Loading a schema validates the bounds (finite numbers, non-negative integers,
  `min <= max`, `minLength <= maxLength`, and `maxLength: 0` only with
  `required: false`), a `default` is checked like any value, JSON Schema import
  maps `minimum` / `maximum` and `minLength` / `maxLength` where JSON Schema
  applies them, and generated examples are clamped or padded to stay valid.
  ([#158](https://github.com/KodYazicam/envsentinel/pull/158), closes
  [#154](https://github.com/KodYazicam/envsentinel/issues/154))
- `check` warns about every line the env parser cannot read
  (`<line N>: <reason>`, one of `not an assignment (no "=")`, `missing
  variable name before "="`, or `invalid variable name`) instead of silently
  dropping it. The line content is never printed, `--strict` escalates the
  warning, `--json` / `--github` carry the line number, `doctor` lists the
  lines in its `env` check, and the MCP `validate_env` tool returns the same
  warnings.
  ([#157](https://github.com/KodYazicam/envsentinel/pull/157), closes
  [#153](https://github.com/KodYazicam/envsentinel/issues/153))
- Secret detection covers Grafana (`glsa_…`), Doppler (`dp.pt.` / `dp.st.` /
  `dp.scim.`), and Terraform Cloud (`….atlasv1.…`) tokens, and the private-key
  header now matches any `-----BEGIN … PRIVATE KEY[ BLOCK]-----`, so PGP and
  SSH2 encrypted keys are caught while public-key blocks stay clean. The
  provider lists in the README, SECURITY.md, and `--help` are updated.
  ([#160](https://github.com/KodYazicam/envsentinel/pull/160), closes
  [#159](https://github.com/KodYazicam/envsentinel/issues/159))

### Fixed

- A file with CR-only line endings (classic Mac) is split on a lone `\r` as
  well as `\r\n` and `\n`, so `A=1\rB=2` yields two entries instead of one
  assignment that swallowed every key after the first.
  ([#155](https://github.com/KodYazicam/envsentinel/pull/155), closes
  [#151](https://github.com/KodYazicam/envsentinel/issues/151))
- `init --force -o .env` refuses to overwrite the env file it just read: the
  resolved paths (and their real paths when both exist) are compared, so
  `./.env`, `--out .env`, and a symlink pointing at `.env` all exit `1` with
  `refusing to overwrite the source env file` before anything is written;
  `-o -` (stdout) is unaffected.
  ([#156](https://github.com/KodYazicam/envsentinel/pull/156), closes
  [#152](https://github.com/KodYazicam/envsentinel/issues/152))

## [1.12.0] - 2026-12-17

A scanning and tooling minor. The scanner learns five more credential families
(xAI, HashiCorp Vault, Mapbox secret tokens, age secret keys, Discord bot
tokens), `.envsentinelignore` gains `!` negation, JSON Schema import resolves
local `$ref` pointers, and `doctor --github` emits Actions annotations. A CLI
fix makes a repeated single-value option an error instead of silently keeping
the last value, the README synopsis now matches the implemented flags, and
seeded property tests cover the parser, example generator, schema and baseline
invariants.

Related: [#138 - feat(ignore): negation patterns in .envsentinelignore](https://github.com/KodYazicam/envsentinel/pull/138), [#140 - feat(json-schema): resolve local $ref pointers](https://github.com/KodYazicam/envsentinel/pull/140), [#142 - fix(cli): stop silently dropping repeated single-value options](https://github.com/KodYazicam/envsentinel/pull/142), [#144 - feat(scan): detect xAI, Vault, Mapbox, age, and Discord bot tokens](https://github.com/KodYazicam/envsentinel/pull/144), [#146 - feat(doctor): --github annotations for failing checks](https://github.com/KodYazicam/envsentinel/pull/146), [#148 - docs: align the CLI synopsis with the implemented flags](https://github.com/KodYazicam/envsentinel/pull/148), [#150 - test: property tests for parse, example, schema, and baseline invariants](https://github.com/KodYazicam/envsentinel/pull/150).

### Added

- `.envsentinelignore` honours a leading `!`: a negated pattern re-includes a
  path matched by an earlier one. Patterns apply in file order and the last
  match wins, the walk does not prune an ignored directory so re-inclusion
  works at any depth, and `--exclude` still takes precedence. `./!name`
  addresses a literal name that starts with `!`. The same matcher covers
  `--staged` / `--since` / `--history` and the MCP `scan_secrets` tool.
  ([#138](https://github.com/KodYazicam/envsentinel/pull/138), closes
  [#137](https://github.com/KodYazicam/envsentinel/issues/137))
- JSON Schema import resolves local `$ref` pointers (`#/$defs/...`,
  `#/definitions/...`) instead of rejecting them: chains are followed and
  sibling keywords merge over the target, pointer tokens are decoded
  (`a~1b` → `a/b`, `a~0b` → `a~b`, `%20` → space), and the root document
  itself may be a `$ref`. External refs, unresolved pointers, cycles,
  non-schema targets, and `$ref` to `false` are clear errors that name the
  field; `allOf` / `anyOf` / `oneOf` / `not` stay rejected.
  ([#140](https://github.com/KodYazicam/envsentinel/pull/140), closes
  [#139](https://github.com/KodYazicam/envsentinel/issues/139))
- Secret detection covers five more families: xAI keys (`xai-`), HashiCorp
  Vault tokens (`hvs.` / `hvb.` / `hvr.`), Mapbox secret tokens (`sk.`; public
  `pk.` tokens stay clean), age secret keys (`AGE-SECRET-KEY-1`), and Discord
  bot tokens. Each kind has positive and negative fixtures, and the provider
  lists in the README, SECURITY.md, and `--help` are updated.
  ([#144](https://github.com/KodYazicam/envsentinel/pull/144), closes
  [#143](https://github.com/KodYazicam/envsentinel/issues/143))
- `doctor --github` prints one Actions workflow command per failing check
  (`::error` / `::warning`) instead of the human report: ok and skipped checks
  print nothing, hint details are appended to the message (still without env
  values), `--workspace` prefixes each annotation with the package path, and
  `--json` / `--github` are mutually exclusive.
  ([#146](https://github.com/KodYazicam/envsentinel/pull/146), closes
  [#145](https://github.com/KodYazicam/envsentinel/issues/145))

### Fixed

- A value flag given twice is an error instead of silently keeping the last
  value (`--env .env --env .env.local` used to read one file). Only
  `--exclude` is repeatable now. `--env -h` reports the missing value instead
  of printing help, `-o` cannot be combined with its alias `--out`, and the
  broken line in the `check` help text is reflowed.
  ([#142](https://github.com/KodYazicam/envsentinel/pull/142), closes
  [#141](https://github.com/KodYazicam/envsentinel/issues/141))

### Changed

- The README synopsis lists `--workspace` for `check`, `example`, `types`, and
  `doctor`, and `-o | --out` everywhere the alias is accepted (`example`,
  `types`, `init`); `--help` matches. The ROADMAP marks `doctor`
  (`--workspace` / `--github`), ignore negation, and local `$ref` as shipped.
  ([#148](https://github.com/KodYazicam/envsentinel/pull/148), closes
  [#147](https://github.com/KodYazicam/envsentinel/issues/147))

### Tests

- Seeded property tests (a deterministic LCG, so a failure reproduces) check
  six invariants: `formatEnvValue` → `parseEnv` and `stringifyEnv` →
  `parseEnv` round-trips over random strings and hostile keys
  (`__proto__`, `constructor`, `toString`), that a generated example
  validates, that `schemaFromEnv` never copies a value, and that a baseline
  suppresses exactly its leaks while a changed value is kept.
  ([#150](https://github.com/KodYazicam/envsentinel/pull/150), closes
  [#149](https://github.com/KodYazicam/envsentinel/issues/149))

**Full changelog:** [v1.11.0...v1.12.0](https://github.com/KodYazicam/envsentinel/compare/v1.11.0...v1.12.0)

## [1.11.0] - 2026-12-17

A history release. `scan --history` looks backwards through git, where a
secret deleted from the tree still lives, and reports the oldest scanned
commit that still contains each finding - with the same skip rules,
baselines, and output formats as a working-tree scan. A path-containment fix
stops names that merely start with dots (`..env`, `..fixtures`) from being
treated as outside the base.

Related: [#134 - scan git history for secrets](https://github.com/KodYazicam/envsentinel/issues/134), [#135 - feat(scan): scan git history for secrets (--history)](https://github.com/KodYazicam/envsentinel/pull/135), [#136 - fix(paths): keep names starting with dots inside the base](https://github.com/KodYazicam/envsentinel/pull/136).

### Added

- `scan --history [--depth <n|all>]`: walk the last `--depth` commits
  reachable from HEAD (default 100, `all` for the whole history), oldest
  first, and scan every changed blob instead of the working tree. Each
  finding reports the oldest scanned commit that still contains it, so a
  secret that was committed once and deleted afterwards is still found -
  the gap a working-tree scan cannot cover. The skip list, `--exclude`,
  `.envsentinelignore`, `--entropy`, baselines, and `--json` / `--sarif` /
  `--github` keep working; `--json` adds a `commit` field and the text
  formats a short SHA. Each path and blob is read once, blobs over 5 MB are
  skipped, and content is streamed through `git cat-file` in bounded chunks.
  It cannot be combined with a target, `--staged`, or `--since`.
  ([#135](https://github.com/KodYazicam/envsentinel/pull/135), closes
  [#134](https://github.com/KodYazicam/envsentinel/issues/134))
- The GitHub Action gains `history` and `history-depth` inputs (the checkout
  needs the full history: `fetch-depth: 0`).
  ([#135](https://github.com/KodYazicam/envsentinel/pull/135))

### Fixed

- A path that merely starts with dots (`..env`, a directory named
  `..fixtures`) was treated as outside the base: `.envsentinelignore`
  patterns never matched it and `doctor` reported no git state for it. Only
  `..` itself and a `../` prefix are outside now.
  ([#136](https://github.com/KodYazicam/envsentinel/pull/136))

**Full changelog:** [v1.10.0...v1.11.0](https://github.com/KodYazicam/envsentinel/compare/v1.10.0...v1.11.0)

## [1.10.0] - 2026-12-17

A project-health release. `envsentinel doctor` answers "is this repository's
environment setup healthy?" in one read-only command - schema, env validation,
git hygiene for `.env`, generated files, and an optional secret scan - and runs
in a monorepo with `--workspace`. `.envsentinelignore` patterns gain `**` for
any number of path segments, and the lost `1.8.0` changelog header is restored.

Related: [#129 - feat(cli): doctor project health check](https://github.com/KodYazicam/envsentinel/pull/129), [#131 - feat(scan): match ** across segments in .envsentinelignore](https://github.com/KodYazicam/envsentinel/pull/131), [#133 - feat(cli): doctor --workspace for monorepos](https://github.com/KodYazicam/envsentinel/pull/133).

### Added

- `envsentinel doctor`: one read-only health check. It reports the schema
  (error when missing or invalid), the env file (warning when missing;
  duplicate assignments warn), validation against the schema using the file
  content only (no `process.env` fill), git hygiene for `.env*` files that are
  not examples (tracked is an error, not ignored is a warning, not being in a
  repository is skipped), `.env.example` / `env.d.ts` freshness (stale is an
  error, a missing example warns, a missing types file is skipped), and an
  optional tree scan with `--scan`. Warnings fail only with `--strict`;
  `--json` prints one `{ ok, checks }` object without env values.
  ([#129](https://github.com/KodYazicam/envsentinel/pull/129), closes
  [#127](https://github.com/KodYazicam/envsentinel/issues/127))
- `doctor --workspace` runs the same checks in every package of
  `envsentinel.workspace.json` (options resolve per package), prints `# package`
  headers, aggregates `--json` into one `{ ok, packages }` object, and exits 1
  when any package fails.
  ([#133](https://github.com/KodYazicam/envsentinel/pull/133), closes
  [#132](https://github.com/KodYazicam/envsentinel/issues/132))
- `.envsentinelignore` treats a `**` segment as zero or more path segments, so
  `**/fixtures` covers a fixtures directory at any depth and
  `apps/**/generated` every nesting level. `*` keeps its single-segment
  meaning, the matcher is memoized, and there is still no negation.
  ([#131](https://github.com/KodYazicam/envsentinel/pull/131), closes
  [#130](https://github.com/KodYazicam/envsentinel/issues/130))

### Fixed

- `CHANGELOG.md` had lost the `## [1.8.0]` header, so its notes ran into the
  1.9.0 section and a per-version extraction (the release workflow) found
  nothing for v1.8.0.

**Full changelog:** [v1.9.0...v1.10.0](https://github.com/KodYazicam/envsentinel/compare/v1.9.0...v1.10.0)

## [1.9.0] - 2026-12-17

A scanner release. A committed `.envsentinelignore` at the scan root is now
honoured by the CLI, the MCP server, and the action, so a repository keeps one
reviewable skip list instead of repeating `--exclude` in every invocation.

Related: [#126 - feat(scan): committed ignore file (.envsentinelignore)](https://github.com/KodYazicam/envsentinel/pull/126).

### Added

- A committed `.envsentinelignore` at the scan root is now honoured: one
  pattern per line (blank lines and `#` comments ignored), matched against the
  leading path segments with `*` inside one segment - the same matcher as
  workspace globs - so `fixtures` ignores the directory and everything below
  it. Paths outside the base never match and the base itself is never ignored.
  The rules apply to directory walks and to `--staged` / `--since` (read from
  the current directory), an explicitly named file is always scanned,
  `--exclude` adds to the file instead of replacing it, and the MCP
  `scan_secrets` tool reads the same file from its `root`.
  ([#126](https://github.com/KodYazicam/envsentinel/pull/126), closes
  [#125](https://github.com/KodYazicam/envsentinel/issues/125))

**Full changelog:** [v1.8.0...v1.9.0](https://github.com/KodYazicam/envsentinel/compare/v1.8.0...v1.9.0)

## [1.8.0] - 2026-12-17

An entropy and CI-action release. The `--entropy` fallback now reads structured
assignments (YAML, JSON, TOML, log lines) and single-line JSON objects instead
of only `.env`-style pairs, and a dotted or hyphenated key such as
`db.password` or `x-api-key` now counts as credential-shaped. The GitHub Action
gains the `entropy` and `since` scan inputs, so the two flags added in v1.6.0
are reachable from CI as well.

Related: [#122 - feat(scan): read structured assignments in the entropy heuristic](https://github.com/KodYazicam/envsentinel/pull/122), [#124 - feat(action): forward scan --entropy and --since](https://github.com/KodYazicam/envsentinel/pull/124).

### Added

- The `--entropy` heuristic reads every assignment on a line, in source
  order: `.env`-style `KEY=value` through the env parser (`export`, quotes,
  escapes, inline comments), one structured `key: value` / `key = value`
  assignment (YAML, JSON property, TOML, log line) with an optional list dash
  and a quoted or dotted key, and every `"key": "value"` pair when a JSON
  object sits on one line. The value half is re-parsed by the env parser, so
  quoting, escapes, and inline comments behave exactly like a `.env` value. A
  leak is attributed to the variable name only when the line holds exactly one
  assignment; the entropy fallback reports the first credential-looking pair,
  at most one finding per line, and provider patterns still win.
  ([#122](https://github.com/KodYazicam/envsentinel/pull/122), closes
  [#121](https://github.com/KodYazicam/envsentinel/issues/121))
- `looksLikeSecretKey` treats any non-alphanumeric character as a word
  separator instead of only `_`. Env-style names (letters, digits, `_`) keep
  their exact previous behavior, while `db.password`, `x-api-key`, and
  `spring.datasource.password` are now recognized as secret keys - and `init`
  marks those keys as secret too.
  ([#122](https://github.com/KodYazicam/envsentinel/pull/122), closes
  [#121](https://github.com/KodYazicam/envsentinel/issues/121))
- The GitHub Action gains two optional inputs: `entropy` (appends
  `--entropy` to the scan) and `since` (scans `--since <ref>` and drops the
  `.` target, which the CLI refuses together with `--since`). The README
  action-input table documents both, and the CI smoke test passes
  `entropy: true` and `since: HEAD` so both code paths run in the `action`
  job.
  ([#124](https://github.com/KodYazicam/envsentinel/pull/124), closes
  [#123](https://github.com/KodYazicam/envsentinel/issues/123))

**Full changelog:** [v1.7.0...v1.8.0](https://github.com/KodYazicam/envsentinel/compare/v1.7.0...v1.8.0)

## [1.7.0] - 2026-12-16

An MCP and scanner release with two parser/CLI fixes. The MCP server gains
`init_schema`, so an agent can bootstrap a schema before validating; the
recursive scan reads more credential-bearing formats and skips more generated
caches; the file-level ignore marker no longer exempts a file that merely
mentions it; unknown escapes in double-quoted values keep their backslash;
and `-o -` is refused in workspace mode, where it cannot produce a valid
document.

Related: [#116 - fix(parse): keep the backslash of an unknown escape in double-quoted values](https://github.com/KodYazicam/envsentinel/pull/116), [#117 - fix(scan): do not exempt a file that only mentions the ignore marker](https://github.com/KodYazicam/envsentinel/pull/117), [#118 - feat(scan): cover more text formats and skip more tool caches](https://github.com/KodYazicam/envsentinel/pull/118), [#119 - fix(cli): refuse -o - with --workspace for example and types](https://github.com/KodYazicam/envsentinel/pull/119), [#120 - feat(mcp): add the init_schema tool](https://github.com/KodYazicam/envsentinel/pull/120).

### Added

- `init_schema`, a read-only MCP tool (`root`, `env`, `name`) that infers an
  envsentinel schema from an existing `.env` file and returns the JSON
  content without writing it. `init` was the only CLI command without an MCP
  counterpart, so an agent could not bootstrap a schema before validating.
  ([#120](https://github.com/KodYazicam/envsentinel/pull/120), closes
  [#115](https://github.com/KodYazicam/envsentinel/issues/115))
- The recursive scan reads more text formats that routinely embed
  credentials - notebooks (`.ipynb`), JSON lines (`.jsonl`/`.ndjson`),
  Terraform state (`.tfstate`), property lists (`.plist`), GraphQL
  (`.graphql`), Nix (`.nix`), C/C++ headers, `.csproj`, and extension-style
  `.secret`/`.credentials` files - plus more extensionless credential files
  (`go.mod`, `Gemfile`, `.vault-token`, `.terraformrc`, `.babelrc`, ...). It
  also skips VCS metadata and package-manager caches (`.hg`, `.svn`, `.yarn`,
  `.pnpm-store`, `.gradle`, `.pytest_cache`, ...).
  ([#118](https://github.com/KodYazicam/envsentinel/pull/118), closes
  [#113](https://github.com/KodYazicam/envsentinel/issues/113))

### Fixed

- A double-quoted value keeps the backslash of an unknown escape
  (`"C:\Users\me"`, `"\d+"`) instead of dropping it; the known escapes
  (`\n`, `\r`, `\t`, `\"`, `\'`, `\\`) still decode.
  ([#116](https://github.com/KodYazicam/envsentinel/pull/116), closes
  [#111](https://github.com/KodYazicam/envsentinel/issues/111))
- The file-level ignore marker is recognized only at the start of a line
  (after optional comment punctuation), not anywhere in the file. A file that
  merely documents the marker - this repository's README, for example - is
  scanned again, while the line and next-line markers keep their anywhere
  semantics.
  ([#117](https://github.com/KodYazicam/envsentinel/pull/117), closes
  [#112](https://github.com/KodYazicam/envsentinel/issues/112))
- `example --workspace -o -` and `types --workspace -o -` fail with a clear
  error instead of printing several generated documents with `# package`
  headers to stdout, which produced a file valid for no package.
  ([#119](https://github.com/KodYazicam/envsentinel/pull/119), closes
  [#114](https://github.com/KodYazicam/envsentinel/issues/114))

**Full changelog:** [v1.6.0...v1.7.0](https://github.com/KodYazicam/envsentinel/compare/v1.6.0...v1.7.0)

## [1.6.0] - 2026-12-16

Five features and a parser fix: scanning can read stdin, limit itself to the
files changed since a git ref, or add an opt-in entropy heuristic; the schema
language gains `pattern`; the scanner knows fifteen more provider families;
and a UTF-8 BOM no longer hides the first variable of an env file.

### Added

- `scan -` reads stdin (UTF-8) and reports findings as `<stdin>`, for piped
  content in hooks and CI. Every output format and baseline works,
  `--staged` and `--exclude` are refused, and a real file named `-` is still
  reachable as `./-`.
  ([#106](https://github.com/KodYazicam/envsentinel/pull/106), closes
  [#100](https://github.com/KodYazicam/envsentinel/issues/100))
- `scan --since <ref>` scans only the working-tree files that differ from a
  git ref (`git diff <ref>`): committed, staged, and unstaged changes are
  included, untracked and deleted files are not, and an unknown ref, a
  missing git, or a non-repository directory fails with a clear message.
  ([#107](https://github.com/KodYazicam/envsentinel/pull/107), closes
  [#101](https://github.com/KodYazicam/envsentinel/issues/101))
- `scan --entropy` adds an opt-in heuristic for unknown providers: long,
  high-entropy values assigned to credential-looking keys are reported as
  `high-entropy-string`, while placeholders, `$VAR` references, paths,
  filler, and lines already matched by a provider pattern are skipped. The
  key heuristic is shared with `init`, and the MCP `scan_secrets` tool
  accepts an `entropy` boolean.
  ([#108](https://github.com/KodYazicam/envsentinel/pull/108), closes
  [#102](https://github.com/KodYazicam/envsentinel/issues/102))
- Schema fields accept `pattern`, a regular expression checked against the
  raw value before coercion (so it works for every field type). An invalid
  regex, a non-string pattern, or a `default` that does not match fails when
  the schema loads, and the error never echoes the value. JSON Schema
  `pattern` is imported for string-typed properties.
  ([#109](https://github.com/KodYazicam/envsentinel/pull/109), closes
  [#103](https://github.com/KodYazicam/envsentinel/issues/103))
- Fifteen more provider families in the secret scan: Notion, Airtable,
  Sentry, Sonar, Databricks, Replicate, Mailchimp, Brevo, PlanetScale,
  Docker Hub, RubyGems, PyPI, Twilio, Plaid, and Firebase Cloud Messaging,
  plus the remaining Shopify token prefixes. Every pattern has a positive
  and a negative fixture.
  ([#110](https://github.com/KodYazicam/envsentinel/pull/110), closes
  [#104](https://github.com/KodYazicam/envsentinel/issues/104))

### Fixed

- A UTF-8 BOM at the start of an env file no longer hides its first
  variable: the parser drops it for every caller (`check`, `diff`, `init`,
  MCP), and `init` reads a BOM-prefixed `package.json` too.
  ([#105](https://github.com/KodYazicam/envsentinel/pull/105), closes
  [#99](https://github.com/KodYazicam/envsentinel/issues/99))

### Pull requests

- [#105 - fix(parse): keep the first key of a BOM-prefixed env file](https://github.com/KodYazicam/envsentinel/pull/105)
- [#106 - feat(scan): read stdin with scan -](https://github.com/KodYazicam/envsentinel/pull/106)
- [#107 - feat(scan): scan only files changed since a git ref (--since)](https://github.com/KodYazicam/envsentinel/pull/107)
- [#108 - feat(scan): opt-in entropy detection for unknown secrets (--entropy)](https://github.com/KodYazicam/envsentinel/pull/108)
- [#109 - feat(schema): pattern constraint for fields (and JSON Schema import)](https://github.com/KodYazicam/envsentinel/pull/109)
- [#110 - feat(scan): cover more provider token families](https://github.com/KodYazicam/envsentinel/pull/110)

**Full changelog:** [v1.5.0...v1.6.0](https://github.com/KodYazicam/envsentinel/compare/v1.5.0...v1.6.0)

## [1.5.0] - 2026-12-16

Six changes close the gap between the CLI, the GitHub Action, and the MCP
server: staged-only scanning for pre-commit hooks, machine-readable `diff`
output, four new Action inputs, two more secret providers, and fixes for
SARIF artifact URIs and nullable JSON Schema enums.

### Added

- `scan --staged` reads the index content of every added, copied, modified,
  or renamed file (`git diff --cached`) for pre-commit hooks, not the working
  tree: an unstaged edit can neither hide a staged secret nor invent one, and
  untracked files are ignored. Content is read through the index blob id, so
  paths containing `:` or starting with `-` are safe, and deleted or
  conflicted paths are skipped. Paths are reported relative to the current
  directory, the built-in skip list, `--exclude`, `--json` / `--sarif` /
  `--github`, and baselines all keep working, a positional target is refused,
  and running outside a git repository fails with a clear message.
  ([#88](https://github.com/KodYazicam/envsentinel/pull/88), closes
  [#87](https://github.com/KodYazicam/envsentinel/issues/87))
- `diff --json` prints one object, `{ ok, example, env, missing, extra }` -
  the exact shape the MCP `diff_env` tool already returns - with quiet
  stderr, and `diff --workspace --json` prints a single aggregate
  `{ ok, packages }` document (or `{ package, ok: false, error }` when a
  package cannot load) instead of one object per package. Human output and
  exit codes are unchanged.
  ([#90](https://github.com/KodYazicam/envsentinel/pull/90), closes
  [#89](https://github.com/KodYazicam/envsentinel/issues/89))
- The GitHub Action gains four inputs that mirror the CLI: `annotations`
  (`--github` for check and scan), `exclude` (newline-separated
  `scan --exclude` paths), `baseline` (`scan --baseline`), and `workspace`
  (`check --workspace`). The README documents every input in a table with an
  example, and the CI smoke test exercises the new inputs.
  ([#92](https://github.com/KodYazicam/envsentinel/pull/92), closes
  [#91](https://github.com/KodYazicam/envsentinel/issues/91))
- `aws-access-key` now matches `ASIA` as well as `AKIA`, covering STS,
  Lambda, and assumed-role temporary credentials, and a new
  `discord-webhook` pattern detects
  `https://discord.com/api/webhooks/<id>/<token>` (and `discordapp.com`).
  Positive and negative fixtures cover both, and the README and `--help`
  provider lists include Discord.
  ([#98](https://github.com/KodYazicam/envsentinel/pull/98), closes
  [#97](https://github.com/KodYazicam/envsentinel/issues/97))

### Fixed

- SARIF `artifactLocation.uri` values are now percent-encoded per path
  segment (after normalizing `\` to `/`), so spaces, `#`, `?`, `%`, and
  non-ASCII characters produce a valid RFC 3986 URI reference and `#` no
  longer turns the rest of a file name into a fragment. Simple paths are
  byte-for-byte unchanged, and a lone surrogate in a hand-built API string is
  encoded as U+FFFD instead of making `encodeURIComponent` throw.
  ([#94](https://github.com/KodYazicam/envsentinel/pull/94), closes
  [#93](https://github.com/KodYazicam/envsentinel/issues/93))
- JSON Schema import now accepts nullable enums:
  `{ "type": ["string", "null"], "enum": ["development", null] }` imports as
  `["development"]` instead of failing. An enum that only allows `null`, and
  `const: null`, are rejected with a clear message because an env value is
  always a string.
  ([#96](https://github.com/KodYazicam/envsentinel/pull/96), closes
  [#95](https://github.com/KodYazicam/envsentinel/issues/95))

### Pull requests

- [#88 - feat: scan staged files for pre-commit hooks (--staged)](https://github.com/KodYazicam/envsentinel/pull/88)
- [#90 - feat: diff --json output (aggregate in workspace mode)](https://github.com/KodYazicam/envsentinel/pull/90)
- [#92 - feat(action): annotations, exclude, baseline, and workspace inputs](https://github.com/KodYazicam/envsentinel/pull/92)
- [#94 - fix(sarif): percent-encode artifact URIs](https://github.com/KodYazicam/envsentinel/pull/94)
- [#96 - fix(json-schema): accept nullable enums](https://github.com/KodYazicam/envsentinel/pull/96)
- [#98 - feat(scan): detect ASIA AWS keys and Discord webhooks](https://github.com/KodYazicam/envsentinel/pull/98)

**Full changelog:** [v1.4.0...v1.5.0](https://github.com/KodYazicam/envsentinel/compare/v1.4.0...v1.5.0)

## [1.4.0] - 2026-12-16

Two new scan surfaces and three fixes: `scan` can emit GitHub Actions
annotations and skip extra paths, a generated `.env.example` now validates
against its own schema, the MCP scan result matches the `--json` shape, and
`init` can no longer commit URL credentials through a schema description.

### Added

- `scan --exclude <path>` (repeatable) skips extra files and directories,
  resolved from the current directory; an explicitly named target that is
  excluded is reported instead of silently passing. The MCP `scan_secrets`
  tool accepts an `exclude` array relative to its root.
  ([#86](https://github.com/KodYazicam/envsentinel/pull/86), closes
  [#85](https://github.com/KodYazicam/envsentinel/issues/85))
- `scan --github` prints GitHub Actions annotations instead of the human
  report: one `::error` per leak with the escaped file path, line, kind, and
  variable name - never a value. It cannot be combined with `--json` or
  `--sarif`, `--write-baseline` refuses it, and a `--baseline` still limits
  the annotations to new findings.
  ([#84](https://github.com/KodYazicam/envsentinel/pull/84), closes
  [#83](https://github.com/KodYazicam/envsentinel/issues/83))

### Fixed

- A generated `.env.example` now validates against the schema that produced
  it: a required plain string field gets the `change-me` placeholder instead
  of an empty value (which `check` reports as missing), an empty `default`
  counts as no default when generating, and an enum prefers its first
  non-empty value.
  ([#78](https://github.com/KodYazicam/envsentinel/pull/78), closes
  [#77](https://github.com/KodYazicam/envsentinel/issues/77))
- The MCP `scan_secrets` tool no longer returns the internal line
  fingerprint: its leaks now have the same shape as `scan --json` (`file`,
  `line`, `kind`, optional `key`).
  ([#80](https://github.com/KodYazicam/envsentinel/pull/80), closes
  [#79](https://github.com/KodYazicam/envsentinel/issues/79))

### Security

- `init` drops a comment block that contains a URL with embedded credentials
  (`scheme://user:password@host`) instead of copying it into the schema
  `description`, where it would be committed.
  ([#82](https://github.com/KodYazicam/envsentinel/pull/82), closes
  [#81](https://github.com/KodYazicam/envsentinel/issues/81))

### Pull requests

- [#78 - fix: generate a valid example for required string fields](https://github.com/KodYazicam/envsentinel/pull/78)
- [#80 - fix: strip line fingerprints from MCP scan results](https://github.com/KodYazicam/envsentinel/pull/80)
- [#82 - fix: keep URL credentials out of inferred schema descriptions](https://github.com/KodYazicam/envsentinel/pull/82)
- [#84 - feat: GitHub Actions annotations for scan](https://github.com/KodYazicam/envsentinel/pull/84)
- [#86 - feat: repeatable --exclude paths for scan (CLI and MCP)](https://github.com/KodYazicam/envsentinel/pull/86)

**Full changelog:** [v1.3.0...v1.4.0](https://github.com/KodYazicam/envsentinel/compare/v1.3.0...v1.4.0)

## [1.3.0] - 2026-12-16

Baseline support for the secret scan, plus two security fixes that stop
scanner blind spots from hiding committed credentials.

### Added

- `scan --baseline <file>` and `--write-baseline <file>`: record the current
  findings once (file, kind, optional key, and a SHA-256 fingerprint of the
  matching line - never the value) and then fail only on new ones. A moved
  line still matches, a changed secret does not. `--json` adds a `baselined`
  count when a baseline is applied, `--sarif` only reports new leaks, `-`
  prints the baseline to stdout, and `baselineFromLeaks` / `applyBaseline` /
  `loadBaseline` / `scanTextWithFingerprints` are exported from the library.
  ([#74](https://github.com/KodYazicam/envsentinel/pull/74), closes
  [#73](https://github.com/KodYazicam/envsentinel/issues/73))
- `check --github` prints GitHub Actions workflow commands instead of the
  human report: one `::error` / `::warning` annotation per issue with the env
  file and the assignment line (the last assignment for a duplicate), and a
  `::notice` per key appended by `--fix`. It works in `--workspace` mode with
  workspace-relative paths and is mutually exclusive with `--json`.
  ([#76](https://github.com/KodYazicam/envsentinel/pull/76), closes
  [#75](https://github.com/KodYazicam/envsentinel/issues/75))

### Security

- `scan` now inspects comment lines, so a commented-out secret
  (`# OPENAI_API_KEY=...`) is reported instead of silently skipped. A leading
  `#` is stripped before the assignment key is inferred, and the
  `envsentinel-ignore` markers keep working inside comments.
  ([#70](https://github.com/KodYazicam/envsentinel/pull/70), closes
  [#69](https://github.com/KodYazicam/envsentinel/issues/69))
- `init` no longer copies a comment block that contains a secret-shaped token
  or an assignment into the schema `description`, so a commented-out
  credential cannot end up in the committed `env.schema.json`.
  ([#72](https://github.com/KodYazicam/envsentinel/pull/72), closes
  [#71](https://github.com/KodYazicam/envsentinel/issues/71))

### Pull requests

- [#70 - fix: scan comment lines for secrets](https://github.com/KodYazicam/envsentinel/pull/70)
- [#72 - fix: never copy a secret from a comment into the schema](https://github.com/KodYazicam/envsentinel/pull/72)
- [#74 - feat: baseline support for scan](https://github.com/KodYazicam/envsentinel/pull/74)
- [#76 - feat: GitHub Actions annotations for check](https://github.com/KodYazicam/envsentinel/pull/76)

**Full changelog:** [v1.2.0...v1.3.0](https://github.com/KodYazicam/envsentinel/compare/v1.2.0...v1.3.0)

## [1.2.0] - 2026-12-16

### Added

- `scan --sarif` prints a SARIF 2.1.0 log (one run, one rule per leak kind,
  file/line locations) for GitHub code scanning and other SARIF consumers.
  `sarifFromLeaks` is exported from the library. `--sarif` and `--json` are
  mutually exclusive.
  ([#58](https://github.com/KodYazicam/envsentinel/pull/58), closes
  [#57](https://github.com/KodYazicam/envsentinel/issues/57))
- Inline suppression for the secret scan: `envsentinel-ignore` on a line,
  `envsentinel-ignore-next-line` above it, or `envsentinel-ignore-file` for the
  whole file. The markers are exact, case-sensitive words and work in any
  comment syntax, in the CLI, SARIF/JSON output, and the MCP tool.
  ([#60](https://github.com/KodYazicam/envsentinel/pull/60), closes
  [#59](https://github.com/KodYazicam/envsentinel/issues/59))
- More tests for the remaining reachable error paths: JSON Schema import
  rejections, schema metadata, `.env` parsing edges, workspace globs, the CLI
  entrypoint check, and MCP tool errors. The coverage gates were raised to
  92% statements / 87% branches / 93% functions / 94% lines.
  ([#66](https://github.com/KodYazicam/envsentinel/pull/66), closes
  [#65](https://github.com/KodYazicam/envsentinel/issues/65))
- `example` and `types` accept `-o -` (or `--out -`) to print their output to
  stdout instead of creating a file named `-`, matching `init`. The `wrote`
  line is suppressed when nothing is written.
  ([#64](https://github.com/KodYazicam/envsentinel/pull/64), closes
  [#63](https://github.com/KodYazicam/envsentinel/issues/63))
- `example --check` and `types --check` verify that the generated file is
  current instead of writing it: exit 0 when it matches, 1 when it is stale or
  missing, and a clear error when it cannot be read. This repository's CI now
  uses it instead of a temp-file diff.
  ([#68](https://github.com/KodYazicam/envsentinel/pull/68), closes
  [#67](https://github.com/KodYazicam/envsentinel/issues/67))
- Secret scan coverage for Google OAuth client secrets (`GOCSPX-`), Supabase
  personal access tokens (`sbp_`), and Groq, Perplexity, OpenRouter, Pulumi,
  New Relic, and Postman keys, plus the remaining Slack `xox` token families
  (`xoxe`, `xoxc`, `xoxd`). Each pattern has a positive and a negative fixture.
  ([#62](https://github.com/KodYazicam/envsentinel/pull/62), closes
  [#61](https://github.com/KodYazicam/envsentinel/issues/61))

## [1.1.0] - 2026-12-16

### Added

- `envsentinel init`: infer `env.schema.json` from an existing env file. Types
  come from each value, secret-looking string keys get `"secret": true`, and
  comment lines directly above a key become its `description`. Values are
  never copied into the schema. Refuses to overwrite unless `--force`; `-o -`
  prints to stdout.
- `parseEnvEntries` (library): assignments in order with the comment block
  above each key; `parseEnv` keeps its exact behaviour.
- `check` warns about duplicate assignments in an env file (`duplicate
  assignment (2 occurrences; the last one wins)`), and `duplicateKeys`
  (library) reports them from `parseEnvEntries`. `--strict` escalates them
  together with unknown keys.
- `--workspace` for `check`, `example`, `types`, and `diff`: every package listed
  in `envsentinel.workspace.json` (relative directory globs, `*` matches one path
  segment) runs with the same options. `check --workspace --json` emits one
  aggregate document; a broken package is reported and the rest still run.
- The recursive scan covers more text formats (shell, Go, Rust, Java, Kotlin,
  Ruby, PHP, C#, Swift, Terraform/HCL, SQL, TOML, INI, properties, XML, `.pem` /
  `.key` / `.crt`, ...) and extensionless credential files (`Dockerfile`,
  `.npmrc`, `.pypirc`, `.netrc`, `.git-credentials`, `.htpasswd`, `.pgpass`,
  `id_rsa`, `credentials`, `kubeconfig`, ...). The policy is one exported
  helper, `isScannableFile`, and the skip list still wins.
- Multi-line quoted values in `.env` files (PEM keys, JSON blobs): the closing
  quote ends the value, continuation lines are kept verbatim, and the parse
  stays linear. Double quotes keep escape handling across lines; single quotes
  stay literal.
- Standard JSON Schema (Draft 2020-12) import. A schema without a `fields`
  map is auto-detected (a `json-schema.org` `$schema`, or `properties` at an
  object root) and converted to envsentinel fields: types, `format`
  email/uri/url, `enum`/`const`, object/array as `json`, `required`,
  `default`, `description`/`title`, `writeOnly`, and `x-envsentinel.secret`.
  Structural keywords (`$ref`, composition, ...) are rejected; other
  assertions are documented as not enforced.
- Secret scan coverage for GitLab PAT/runner tokens, Hugging Face,
  DigitalOcean, SendGrid, Shopify, Square, Linear, and Slack app-level
  tokens, each with a positive and a negative fixture.
- Provider-aware `.env.example` placeholders for common URL keys (database,
  Supabase, Sentry, GitHub, GitLab, OpenAI, Anthropic, Stripe, Slack, Discord).
- The recursive scan skips more build and vendor output directories (`out`,
  `target`, `.svelte-kit`, `.angular`, `bower_components`, ...).
- `check --fix`: appends missing keys that declare a `default` to the env file
  (creating it if needed) before validating. Existing lines and keys are kept,
  values are escaped, and only key names are reported. `--json` includes a
  `fixed` array.

### Changed

- CI runs the built CLI on Node 20 (the published runtime floor) in addition to
  the Node 22/24 test matrix. CONTRIBUTING documents that development needs
  Node 22.12+ because Vitest 5 does not support Node 20.
- README documents the `--out` alias for `-o`.
- Added positive and negative fixtures for every secret pattern.
- Secret fixtures in the scanner tests are now assembled at runtime.
- Added in-memory MCP protocol tests that exercise every registered tool and
  error path, and raised the coverage gates to 85% statements / 80% branches /
  85% functions / 85% lines.
- CI runs with read-only repository permissions, cancels superseded runs, and
  checks the publishable tarball with `npm pack --dry-run`.
- CI smoke-tests the composite GitHub Action against this repository's
  `.env.example`.
- Test secrets come from a shared runtime-assembled fixture, and CI runs
  `envsentinel scan .` so the repository stays clean under its own scanner.
- Regenerated `.env.example` from the current schema; CI now diffs the generated
  example so it cannot drift again.
- Added CLI command-surface tests (version, MCP help/refusal, unknown command,
  diff paths, clean scan, `process.env` filling), bringing coverage to 91.09%
  statements / 86.12% branches / 92.91% lines.
- `parseSchema` now validates field metadata (`required`, `secret`, `default`,
  `values`, `description`) and rejects defaults that do not coerce for their
  type. `values` is only accepted on enum fields, and duplicate enum values are
  rejected.
- Quoted `.env` values now unescape `\\`, `\r`, and unknown escapes
  consistently, so `parseEnv(stringifyEnv(map))` round-trips backslashes,
  quotes, and tabs.
- Whitespace-only values are rejected for `number` fields instead of coercing
  to `0`.
- `stringifyEnv` escapes newline-bearing values like any other value instead
  of throwing; `parseEnv` round-trips them, so no assignment can be injected.
- `parseSchema` rejects unknown field properties (`"requird": false`) instead
  of silently ignoring them, so a typo cannot change validation semantics.

### Fixed

- Field and variable names that collide with `Object.prototype` members
  (`__proto__`, `constructor`, `toString`, `hasOwnProperty`, ...) are handled as
  ordinary keys: `check` no longer crashes on a declared `hasOwnProperty`
  field, inherited members are not mistaken for assigned values, and
  `__proto__` assignments survive parsing, `--fix`, and `init` instead of being
  silently dropped.
- Value flags accept the `--flag=value` form (`--schema=env.json`, `-o=env.d.ts`);
  an empty value reports `missing value for <flag>`.
- A schema file saved with a UTF-8 BOM now loads, and schema JSON errors no
  longer echo file content (which can contain secret-looking defaults).
- `example` / `types` write failures and `diff` read failures are prefixed with
  the path instead of a raw `ENOENT` / `EISDIR` message.
- `scan` rejects FIFOs, sockets, and devices instead of possibly blocking
  forever, and an unreadable explicitly named target is an error instead of a
  clean scan. Recursive scans only collect regular files, in a stable order.
- `scan --json` no longer writes the human `secret file:line kind` lines to
  stderr; it prints exactly one JSON object.
- A missing scan target reports `scan target not found: <path>` instead of a
  raw `ENOENT` stack, and an unreadable `--env` path reports
  `<file>: cannot read env file (...)` instead of `EISDIR`.
- A flag followed by another flag (`--schema --strict`) reports
  `missing value for --schema` instead of using `--strict` as the value.
- The MCP `scan_secrets` tool errors when `root` is missing or not a directory
  instead of returning a clean scan with zero files.
- Path-based `sqlite:` URLs (`sqlite:./app.db`, `sqlite::memory:`) validate;
  hostless network URLs are still rejected.
- Single-quoted `.env` values are literal (no backslash unescaping), and
  `KEY= # comment` parses as an empty value while `KEY=#value` keeps the hash.
- The MCP help example uses the published package name
  `@kodyazicam/envsentinel`.
- `example` escapes schema-provided names, descriptions, defaults, and enum
  values. Newlines can no longer inject an extra assignment into the generated
  `.env.example`.
- Malformed JSON fields report `not valid JSON` instead of echoing a snippet of
  the value in `check`, `check --json`, or the MCP `validate_env` tool.
- `scan --json <dir>` now scans `<dir>`; the positional target was ignored when
  it followed a flag.
- A flag without a value (`--schema`, `--env`, `-o`, ...) reports
  `missing value for <flag>` instead of silently using the default.
- `envsentinel <command> --help` prints help instead of running the command.
- Secret scan metadata now recognises `export KEY=value` and reports `KEY`.
- The release workflow skips GitHub Release creation when the release already
  exists, matching the existing npm publish fallback.
- The GitHub Action no longer forces `env.schema.json` when the `schema` input
  is omitted; it follows the CLI fallback (`env.schema.json`, then
  `envsentinel.schema.json`).
- An unreadable schema path (for example a directory) reports
  `cannot read schema` instead of the misleading `invalid JSON`.
- Unknown CLI options are rejected (`unknown option: --stict-file`) instead of
  silently ignored, a value on a boolean flag is an error, unexpected
  positional arguments are rejected, and `--` ends option parsing.
- `check --fix` only treats a missing env file as empty; an existing file that
  cannot be read aborts instead of being overwritten with defaults.
- Workspace wildcards no longer expand hidden directories or build/vendor
  output (`node_modules`, `dist`, ...); explicit patterns still address them.
- `export` followed by a tab (or any whitespace) is parsed as an assignment,
  in both `.env` parsing and scan metadata.
- `scan --json` counts only files that were actually read in `filesScanned`.
- Standard JSON Schema boolean property schemas (`"A": true`) are accepted;
  `false` is rejected with a clear error.

### Security

- Replaced potentially backtracking regular expressions in `.env` parsing,
  email validation, and assignment detection with bounded linear scans.
- Upgraded `vitest` and `@vitest/coverage-v8` to 5.1.0, clearing the dev-only
  dependency advisories.
- Hardened generated-file escaping and removed value content from JSON
  coercion diagnostics (see Fixed).
- GitHub Action inputs are passed to the shell through environment variables
  instead of direct `${{ inputs.* }}` interpolation.

## [1.0.1] - 2026-11-01

### Fixed

- Release workflow treats npm dist-tags as an already-published fallback while
  package metadata is still propagating.

## [1.0.0] - 2026-11-01

### Added

- First public npm release: `@kodyazicam/envsentinel`.
- Schema validation for `.env` files with coercion for string, number, boolean,
  URL, email, enum, and JSON fields.
- Secret scanning for AWS, GitHub, OpenAI, Anthropic, Stripe, Slack, Google,
  Telegram, npm, and PEM private key patterns.
- `.env.example` and TypeScript declaration generation from one JSON schema.
- `.env` versus `.env.example` key diff.
- GitHub Action for CI validation and secret scanning.
- `envsentinel mcp`: a local stdio Model Context Protocol server.
- MCP tools: `validate_env`, `scan_secrets`, `generate_example`,
  `generate_types`, and `diff_env`.
- `envsentinel/mcp` export for building the MCP server programmatically.

### Notes

- MCP output never includes environment values or secret values.
- `@modelcontextprotocol/server` and `zod` are optional dependencies, loaded
  only by the MCP command.
- No network calls, no cloud service, and no API keys.
