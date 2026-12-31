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

Use `pnpm agent create "Research assistant"` to create an agent by display name. Run `pnpm agent list` to find its ID. Commands that accept `<agent>` take the full ID or a unique prefix of at least four characters.

## Checks & Tests

```sh
pnpm check                             # Typecheck, lint, format check, policy, unit/integration tests
pnpm format                            # Format code with Oxfmt
pnpm test:e2e                          # Playwright browser E2E tests
```

## Tool approvals

- `auto` lets agents work in their sandbox, create artifacts, contact peers and manage their own schedules. Deleting an artifact, which can be undone for seven days, runs without a prompt when the operator directly asks for it. Agent creation still asks by default. Chat MCP registration and assignment require exact operator commands.
- For eligible calls, choose once (the default), this conversation (up to 24 hours), or future conversations. A grant starts only when the exact approved call consumes its approval. It applies to direct operator runs for that agent and configuration version. Change the settings to revoke it; For an owner message with `sessionMode: 'new'`, only `sessionReset: true` confirms a new conversation and revocation of conversation grants. Replays and older Workers do not confirm a reset.
- Write-enabled MCP assignments default to `auto`. Recognized issue, comment, branch, file and pull request writes on official endpoints run without a prompt. Merges, deletion, access changes, `.github` edits, destructive hints and unrecognized writes require a one-time decision. The MCP `ask` setting prompts for writes and survives resync. Read-only tools on the same server can still run without a prompt. Existing `ask` entries, including those set by earlier versions, must be changed to `auto` to opt in.
- Peer requests run in isolated context with only time, agent discovery and bounded contact delegation. Scheduled work cannot create recurring schedules. A reservation stops after 100 claimed executions (365 when it runs at most once a day), including failures. Pausing, editing or resuming does not reset the counter. Existing reservations start with the number of retained occurrences.

## Chat diagnostics

- Open `/api/diagnostics` in the authenticated UI to list readable agents. Use `?agent=<agentId>` for the latest 20 submissions or add `&submission=8` for one. `failureSeqs` links failed steps to `events` even when the agent eventually answered.
- The API reads the latest 512 events. All recorded events are archived as verified gzip JSONL under `archive/<agentId>/diagnostics/v1/` in R2 until agent purge. Events include the Worker version, Git SHA when available, Pi Durable and config versions, but no chat text, tool arguments or credentials.
- **Private message log:** Working agents archive chat payloads under `archive/<agentId>/messages/v1/` until agent purge. Match sequence numbers to diagnostics; payload batches have independent ranges. `context` holds the model input (system instructions, history, attachments and tool definitions), `assistant` holds text and tool calls, `tool` holds committed results, and `mcp` holds the remote tool name, arguments and decoded result before validation or clipping. User and peer speech is also recorded. Older batches may contain only speech clipped at 65,536 UTF-16 code units (`truncated: true`); there is no backfill. These verbatim records can contain sensitive data. Restrict bucket access accordingly. Transport headers and provider credentials are not recorded with requests. The diagnostic API and Workers log events do not include these bodies.
- See the [Kodama logs skill](.agents/skills/kodama-logs/SKILL.md) for scoped, read-only investigation. `runtime_info` reports the live build and limits; `get_usage` counts recent model input/output tokens, not account spend. `list_approvals` and `approval_status` expose decision metadata, not execution results. `remember` is asynchronous: use `memory_job_status` with its `jobId` to check persistence. `memory_list` and `list_skills` show visible records and procedures.

## Deployment

For existing installations, apply [management migration 0013](packages/agents/sql/management/migrations/0013_main_agent.sql) to `MANAGEMENT_DB` during the Worker upgrade. Pause traffic while migrating and switching versions. The previous Worker reads a column that this migration removes.

- `packages/agents`: `pnpm run deploy --secrets-file /path/to/agents-secrets.env` (first deploy with `CREDENTIAL_KEK_V1`), then `pnpm run deploy`. The command creates missing D1 databases, applies pending migrations, publishes the Worker, then starts the settings migration and waits for it to finish. A failed or declined D1 migration stops the deployment. The deployment token needs D1 Write and Workers Scripts Write access. A settings migration failure does not roll back the Worker; rerun the command after resolving the error. Already migrated settings are not rewritten. `--dry-run` skips both migrations.
- `packages/ui`: Configure `ACCESS_TEAM_DOMAIN` and `ACCESS_AUD` in `packages/ui/wrangler.jsonc`, then `pnpm --filter @kodama/ui run deploy`.
