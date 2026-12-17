# Roadmap

Small, shippable steps. Upvote or comment on an issue if you want something moved up.

## Now

- [x] Schema validation, secret scanning, `.env.example` and TypeScript types
- [x] MCP server (`envsentinel mcp`)
- [x] Document every secret pattern with a positive and negative fixture
- [x] `--fix` for missing keys with defaults
- [x] `init` to bootstrap a schema from an existing `.env`
- [x] `scan --history` to find secrets that were committed and later deleted
- [x] `doctor` health check, with `--workspace` and `--github` annotations
- [x] Negation (`!pattern`) in `.envsentinelignore`
- [x] Local `$ref` pointers in JSON Schema import

## Next

- [ ] Publish the GitHub Action to the Marketplace (the composite action lives in `action.yml`)
- [x] JSON Schema Draft 2020-12 import
- [x] Monorepo config (`envsentinel.workspace.json`)
- [x] Better placeholders for provider-specific URLs

## Later

- [ ] VS Code diagnostics
- [ ] `kodyaz` umbrella CLI
