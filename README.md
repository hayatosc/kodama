# Kodama

Durable AI agents on Cloudflare Workers (Durable Objects, D1, R2) with a SvelteKit UI.

## Packages

- `packages/agents`: Private Cloudflare Worker (`AgentService` RPC, `Agent` Durable Object, memory store, credentials vault, tools, local CLI).
- `packages/ui`: SvelteKit 3 + Tailwind CSS v4 Cloudflare Worker binding `AGENT_SERVICE`.

## Setup

```sh
mise install
pnpm install
pnpm --filter @kodama/agents db:prepare
pnpm --filter @kodama/agents cf:types
```

Create `packages/agents/.dev.vars` with a 32-byte base64 encryption key:

```dotenv
CREDENTIAL_KEK_V1=...
```

## Development

```sh
pnpm dev:agents                        # Start the agents Worker
pnpm --filter @kodama/ui dev           # Start the UI Worker
pnpm agent --help                      # Local CLI for agents & credentials
pnpm --filter @kodama/ui storybook     # Component Storybook
```

## Checks & Tests

```sh
pnpm check                             # Typecheck, lint, format check, policy, unit/integration tests
pnpm format                            # Format code with Oxfmt
pnpm test:e2e                          # Playwright browser E2E tests
```

## Deployment

- `packages/agents`: `pnpm run deploy --secrets-file /path/to/agents-secrets.env` (first deploy with `CREDENTIAL_KEK_V1`), then `pnpm run deploy`.
- `packages/ui`: Configure `ACCESS_TEAM_DOMAIN` and `ACCESS_AUD` in `packages/ui/wrangler.jsonc`, then `pnpm --filter @kodama/ui run deploy`.
