# Security Policy

envsentinel reads `.env` files and source on the local machine. It never uploads them.

## What `scan` is

`scan` is a **linter**, not a secret-management product. It looks for well-known token shapes (AWS, GitHub, GitLab, OpenAI, OpenRouter, Anthropic, Groq, Perplexity, Stripe, Slack, Google, Telegram, npm, Hugging Face, DigitalOcean, SendGrid, Shopify, Square, Linear, Supabase, Pulumi, New Relic, Postman, Notion, Airtable, Sentry, Sonar, Databricks, Replicate, Mailchimp, Brevo, PlanetScale, Docker Hub, RubyGems, PyPI, Twilio, Plaid, Firebase, xAI, Vault, Mapbox, Grafana, Doppler, Terraform Cloud, age, Discord bot tokens, PEM). It will miss entropy-only secrets unless you opt in to the heuristic (`--entropy`), and it will miss custom formats. Do not treat a green `scan` as “no secrets in git.”

`scan` prints **file:line, kind, and the variable name when it can infer one**. It never prints the secret value.

## `check` and process.env

By default `check` fills missing schema keys from `process.env` so CI can inject production values. Use `--strict-file` if you want the file alone to be the source of truth. Use `--strict` to fail on unknown keys in the file.

## Reporting

Open a private advisory on [KodYazicam/envsentinel](https://github.com/KodYazicam/envsentinel/security/advisories/new).
