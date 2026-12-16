# Contributing to envsentinel

## Requirements

- Runtime (CLI and library): Node.js **20+**, as declared in `engines`.
- Development: Node.js **22.12+** and npm 10+. Vitest 5, used by the test suite, does not support Node 20; CI still smoke-tests the built CLI on Node 20 to guard the runtime floor.

## Setup

```bash
npm ci
npm test
npm run typecheck
```

- Schema load must go through `parseSchema` (no raw `JSON.parse` casts).
- `scan` must not print secret values.
- New field types need coerce + example placeholder + a test.
- Keep the Apache-2.0 license notice intact.
