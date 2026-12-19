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

Create `packages/agents/.dev.vars` with a 32-byte base64 encryption key. Provider API keys and subscription tokens belong in the encrypted credential store. A fresh install starts from any connected provider; OpenAI is not required.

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

## Chat diagnostics

- Open `/api/diagnostics` in the authenticated UI to list readable agents. Use `?agent=assistant` for the latest 20 submissions or add `&submission=8` for one. `failureSeqs` links failed steps to `events` even when the agent eventually answered.
- The API reads the latest 512 events. All recorded events are archived as verified gzip JSONL under `archive/<agentId>/diagnostics/v1/` in R2 until agent purge. Events include the Worker version, Git SHA when available, Pi Durable and config versions, but no chat text, tool arguments or credentials.
- **Private message log:** Working agents archive chat payloads under `archive/<agentId>/messages/v1/` until agent purge. Match the filename and sequence number to diagnostics. `context` holds the model input (system instructions, history, attachments and tool definitions), `assistant` holds text and tool calls, `tool` holds committed results, and `mcp` holds the remote tool name, arguments and decoded result before validation or clipping. User and peer speech is also recorded. Older batches may contain only speech clipped at 65,536 UTF-16 code units (`truncated: true`); there is no backfill. These verbatim records can contain sensitive data. Restrict bucket access accordingly. Transport headers and provider credentials are not recorded with requests. The diagnostic API and Workers log events do not include these bodies.
- See the [Kodama logs skill](.agents/skills/kodama-logs/SKILL.md) for scoped, read-only investigation. `runtime_info` reports the live build and limits; `get_usage` counts recent model input/output tokens, not account spend. `list_approvals` and `approval_status` expose decision metadata, not execution results. `remember` is asynchronous: use `memory_job_status` with its `jobId` to check persistence. `memory_list` and `list_skills` show visible records and procedures.

## Deployment

- `packages/agents`: `pnpm run deploy --secrets-file /path/to/agents-secrets.env` (first deploy with `CREDENTIAL_KEK_V1`), then `pnpm run deploy`.
- `packages/ui`: Configure `ACCESS_TEAM_DOMAIN` and `ACCESS_AUD` in `packages/ui/wrangler.jsonc`, then `pnpm --filter @kodama/ui run deploy`.
