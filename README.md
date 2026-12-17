# Kodama

Pi Durable agents on Cloudflare Durable Objects, managed with the `cf` CLI.

Each agent has a server-issued UUID, its `agentId`, in a registry in the management D1 database,
and addresses **one agent = one Durable Object**. The object owns its SQLite-backed Pi session,
conversation history, inbox, recovery alarm, and applied configuration version. The seed creates
the first agent, a general-purpose assistant. People, services, and agents manage agents alike
through the same default `AgentService`. Agent orchestration and model-invoked delegation tools can be added on top
of the RPC transport.

```text
packages/
  agents/                 @kodama/agents: RPC Worker and Durable Objects
    cloudflare.config.ts  cf bindings, secrets, Durable Object exports, cron trigger
    sql/                  SQL migrations per database and pi-tables.sql for Reylo typechecking
    src/index.ts          Service-binding RPC entrypoint (AgentService)
    src/control-plane/    The management database: queries/, *.repository.ts, *.service.ts, config, models
    src/control-plane/workflows/
                          AgentService management: registry, configuration versions, seed, reconciliation
    src/credentials/      Encrypted vault (queries/, *.repository.ts, *.service.ts), OAuth refresh, grants
    src/lib/              Generic helpers that import nothing else from src/
    src/agent/            Agent RPC, working-agent options, and domain services (*.service.ts)
      runtime/            Shared execution: Pi harness, SSE, alarms, configuration, pruning
      local-db/           Object SQLite: queries/, *.repository.ts, and migrations
      dedicated/          Internal agents that support Kodama; memory/ manages long-term memory
    src/agent-object.ts   Selects the working or dedicated agent in the single AGENTS namespace
    src/tools/            Model-facing tool schemas, descriptions, and result formatting
      memory/             Memory tools for working and dedicated agents
      web/                Web search and page fetch tools and external providers
    src/memory/           Memory workflows: extraction permissions, prompts, pruning, archive, skill rules
      store/              D1 queries/, *.repository.ts, and *.service.ts for memory, skills, and archive
      extraction/         Entry reads, record evidence, and permission-checked writes
    src/protocol.ts       Transport data types (safe to import as types in a UI)
    src/testing/          Shared test helpers; tests sit next to their modules as *.test.ts
  ui/                     Web UI (SvelteKit on Workers): the workspace, behind Cloudflare Access
```

## Documentation

- [docs/agents.md](docs/agents.md): the agent runtime, RPC contract, events, development,
  testing, and deployment.
- [docs/memory.md](docs/memory.md): long-term memory, the memory agent, pruning and the archive,
  skills, and shared memory.
- [docs/testing.md](docs/testing.md): how the tests run in Node and workerd, the shared workerd
  runtime, and CI sharding.
- [docs/mcp.md](docs/mcp.md): the agents-side MCP client.
- [docs/credentials.md](docs/credentials.md): the encrypted credential vault and provider logins.
- [docs/extensions.md](docs/extensions.md): agent extensions and their shared contracts.
- [docs/usage.md](docs/usage.md): model usage accounting.
- [docs/single-operator.md](docs/single-operator.md): the single-operator trust boundary.

## Development

[mise](https://mise.jdx.dev) installs the pinned toolchain from `mise.toml`: Node.js and pnpm
12.14.0. `vite-plus` is managed solely as a workspace dependency in `pnpm-workspace.yaml`, so
dependencies install with `pnpm install` and scripts run with `pnpm`.

```sh
mise install
pnpm install
cp packages/agents/.dev.vars.example packages/agents/.dev.vars
# Set only CREDENTIAL_KEK_V1 (base64 of 32 random bytes); never put provider keys here.
pnpm dev:agents
```

`vp dev` (Vite+ with the Cloudflare Vite plugin, which reads `cloudflare.config.ts`) starts the
Worker. There is no browser page. Production
calls use a Worker service binding or DO binding; local CLI access is described below.
The preferred initial model uses `DEFAULT_MODEL_PROVIDER` and `DEFAULT_MODEL_ID` in
`cloudflare.config.ts` when that provider has a credential. Otherwise the seed uses whichever
configured provider has a model. OpenAI is not required to start. Defaults apply only to new
agents. Each agent's configuration is a sequence of versions in the management database, changed
through `AgentService`.

```sh
pnpm check
cd packages/agents
pnpm build
pnpm cf:types
```

Local checks cover types (`tsrs` for agents and `rsvelte-check --tsgo` for UI; `typecheck:compat`
checks agents with `tsc`, which CI runs), type-aware Oxlint, Oxfmt for TypeScript and Svelte (both through Vite+),
the repository policy check (`pnpm policy`), UI unit tests, and workerd integration tests.
Tests mock only the external model fetch; RPC, Pi Durable, SQLite, eviction, and
alarms run in the Workers runtime without a real API key.
`cf build` produces `.cloudflare/output/v0/` locally without deploying.
Generated runtime types and local state are ignored by Git.

From `packages/ui`, use `pnpm storybook` to preview the UI mockups and `pnpm build-storybook`
to build them. See [packages/ui/README.md](packages/ui/README.md) for the UI stages and tooling.

## Local agent CLI

Set the local encryption key `CREDENTIAL_KEK_V1` in `packages/agents/.dev.vars`, then start
`pnpm dev:agents`. Provider credentials belong in the encrypted local credential store, not
`.dev.vars`. In another terminal, register them through the CLI from the repository root:

```sh
# Read the key from a protected source; never pass its value as a command-line argument.
pnpm agent credentials add --provider openai < /secure/path/openai-key
# Or use --key-from-env ENV_NAME with an explicitly supplied, temporary shell variable.
# Alternatively, login first: pnpm agent credentials login --provider openai
pnpm agent seed
pnpm agent create second --name "Second agent"
pnpm agent credentials list
pnpm agent list
pnpm agent send assistant "Hello!"
pnpm agent send second "Hello!"
pnpm agent send assistant "Continue the conversation."
pnpm agent snapshot assistant
pnpm agent cancel assistant
pnpm agent pause second    # also resume, archive, restore, delete
```

Login and registration lazily initialize the stable installation ID without creating agents.
Each provider has one credential, used by every agent whose model is on that provider; adding a key
or logging in replaces the provider's previous one. A fresh seed uses its preferred model when
that provider has a credential, and otherwise any configured provider. Login accepts every
subscription provider Pi ships (`pnpm agent credentials login --provider anthropic`, and the
same for `openai`, `openai-codex`, `github-copilot`, `openrouter`, `kimi-coding`, `meta`, `xai`,
and `radius`). Google AI Ultra uses a desktop OAuth client and is connected from Settings.

`seed` creates the first agent, a general-purpose assistant with the slug `assistant`.
`send` resolves existing agents without implicitly seeding. An agent is named by its UUID,
its slug, or a unique UUID prefix, and it retains its
conversation in local Durable Object storage.
`send` prints assistant text as it arrives and exits nonzero on model failure or
an interrupted stream. Request IDs appear on stderr. For a retryable send, use the full agent UUID
and choose an explicit request ID before the first attempt. Repeat the command unchanged; a slug
can be reassigned:

```sh
# Set agentId to the full UUID from pnpm agent list.
pnpm agent send "$agentId" "Hello!" --request-id my-test-1
pnpm agent send assistant "Change direction." --steer
pnpm agent send assistant "Hello!" --events
pnpm agent --help
```

`--events` prints JSON events for debugging. Completed retries display the saved
answer for that request. Use `snapshot` to inspect the conversation. Ctrl+C disconnects the CLI;
use `cancel` to stop work and withdraw queued messages. Automatic provider retries
can keep `send` waiting until recovery or cancellation.

The CLI connects to a token-authenticated adapter at `127.0.0.1:5173`, which calls
the existing Durable Object RPC methods. The adapter is selected only in the
`development` mode. Standard `cf build` / `cf deploy` use the private production
entrypoint. Do not deploy with `--mode development`. An automatically generated
token lives in ignored `.cloudflare/cli-token`; restart the dev server if another
development configuration evaluation replaces it. No additional CLI dependency
or Wrangler installation is needed. This CLI targets local agents, not deployed ones.

## RPC contract

The default `AgentService` Worker exposes:

| Method                                         | Result                                       |
| ---------------------------------------------- | -------------------------------------------- |
| `send(agentId, { requestId, content })`        | SSE response through terminal submission     |
| `subscribe(agentId)`                           | Continuous agent-wide SSE observation        |
| `sendMessage(agentId, { requestId, content })` | Durable acceptance with `submissionId`       |
| `submission(agentId, requestId)`               | Submission status, or `undefined`            |
| `snapshot(agentId)`                            | Committed user/assistant messages and `busy` |
| `cancel(agentId)`                              | Stop current work; resolves once idle        |

Agent IDs are lowercase UUID v7 values generated by the `uuid` package and stored in the registry; an ID that is not registered is rejected
before any Durable Object is created. Request IDs contain 1–128 letters, digits, `_`, or `-`. Messages must be nonblank and at most 16000 characters.
Reuse the same request ID and content to retry a delivery; use a new request ID
for a new turn. Request IDs are scoped to the receiving agent's root conversation.
Input arriving while an agent is busy is queued by Pi Durable. Messages accept an
optional `whenBusy: 'followUp' | 'steer'` in `send`, `sendMessage`, and `Agent.sendTo`.
The default, `followUp`, waits for the current run to answer and starts the next run.
Use `steer` to join the current run after its current tool round, for example:

```ts
import { v7 as uuidv7 } from 'uuid'

await env.AGENT_SERVICE.sendMessage(agentId, {
  requestId: uuidv7(),
  content: 'Prioritize the failing tests.',
  whenBusy: 'steer',
})
```

Neither mode interrupts an executing tool. When idle, both start a run immediately.

For chat, use `send()` to submit input and receive its streaming response in one RPC.
Use `subscribe()` for continuous agent-wide observation.
For one-off status checks, call `submission()` until it settles. `done` means an answer was committed;
`unanswered` means generation did not produce an answer; its `reason` (for example
`model_error`) and text `detail` (such as the provider error message) say why. Other
Pi submission states are preserved in the typed result. Read `snapshot()` to display messages.
`snapshot()` returns committed text; `subscribe()` also streams in-flight generation
and tool execution events.

Like opencode, transient provider failures (rate limits, 5xx, request timeouts after
5 minutes, dropped connections) do not fail a turn: the agent waits and retries
without an attempt limit, backing off from 2 to at most 30 seconds. The wait is
durable and survives object eviction. Non-retryable errors such as invalid
credentials or exhausted quota settle the turn as `unanswered`.

`cancel(agentId)` is the way out of a long retry or an unwanted run, like pressing
Esc in opencode. It stops the current run, including an in-flight model request
or a retry wait, and withdraws queued input. Those submissions settle as
`unanswered`, and open `send()` streams close with that receipt. History and
configuration are kept, so a held configuration version and new messages apply immediately after.

`Agent.sendTo(targetId, message)` admits the target from the registry and calls its
`sendMessage` over Durable Object RPC. The opt-in `contact_agent` tool reuses this path, accepts a
UUID, slug, or unique prefix, and waits up to 30 seconds for the correlated answer before returning
accepted/pending. Enable it locally with `pnpm agent tools assistant current_time contact_agent`.
Messages identify their sender; a persisted three-hop cap allows multi-stage delegation while
bounding cycles. The memory agent cannot use it. See [Agent to agent](docs/agents.md#agent-to-agent).

Working agents can opt into `schedule_task`, `list_scheduled_tasks`, and `cancel_scheduled_task`
for durable one-shot, fixed-interval, and timezone-aware cron reservations. Due work enters the normal
conversation queue; missed ticks coalesce and each reservation runs without overlapping itself.
See [Scheduled tasks](docs/agents.md#scheduled-tasks) for tool arguments, limits, and permission rules.

Active work has a recovery alarm. On wake, the object reopens Pi's SQLite storage,
reconstructs pending tasks, and resumes the scheduler. Once tasks settle, the
alarm is removed. Model calls can be repeated after interruption; request ID
deduplication prevents duplicate durable inputs, not exactly-once provider billing.

## Web UI

`packages/ui` is a SvelteKit app built by `@sveltejs/adapter-cloudflare` into the `kodama-ui`
Worker (`packages/ui/wrangler.jsonc`). It binds `AGENT_SERVICE` to the `kodama-agents` Worker and
holds no D1 database and no secret. Cloudflare Access protects it: `hooks.server.ts` verifies the
Access JWT (signature, `ACCESS_TEAM_DOMAIN`, `ACCESS_AUD`, lifetime) on every request before a page,
remote function, or stream reaches `AgentService`, and refuses every request while those settings
are empty, except in `vite dev`.

```sh
pnpm dev:agents                        # the agents Worker, in one terminal
pnpm --filter @kodama/ui dev           # the UI; its binding finds the agents Worker locally
pnpm --filter @kodama/ui run deploy    # build and deploy kodama-ui (set the Access vars in packages/ui/wrangler.jsonc first)
```

The workspace (`/`) lists the registry, follows every working agent's `subscribe` events over one
`EventSource` (`GET /api/events` merges them), sends with `sendMessage` (`steer` on Enter during a
run, `followUp` on Tab), cancels, resolves deferred calls, and saves the model and tools as a new
configuration version. After seeding the first agent, ask an agent in chat to create another and
approve the `create_agent` call. Its settings modal (the sidebar's settings button, or `/#settings`)
manages existing agents (rename, pause, resume, archive, restore, delete), configuration versions with rollback, credentials (one per provider: register or replace,
and revoke after seeing which agents use it), usage, audit, and the consistency report. Browser code imports data
contracts with `import type` from `@kodama/agents/protocol` only. See
[packages/ui/README.md](packages/ui/README.md).

## Deployment

From `packages/agents`, log in and prepare the databases and bucket as described in
[docs/agents.md](docs/agents.md#deployment). For the **first deploy**, put only `CREDENTIAL_KEK_V1`
(base64 of 32 random bytes) in a private `.env` file outside the repository, then run
`pnpm run deploy --secrets-file /secure/path/agents-secrets.env`. Later deploys use `pnpm run deploy`
and inherit the existing key. Keep the same key: changing it makes stored credentials unreadable.
Register provider credentials through the trusted management RPC into encrypted D1, then seed.
This repository uses `cf`, `cloudflare.config.ts`, and the Cloudflare Vite plugin;
In the agents package Wrangler is only a transitive dependency; the UI invokes Wrangler directly.

## References

- [Pi Durable on Cloudflare](https://earendil.com/posts/pi-durable-on-cloudflare/)
- [Cloudflare cf CLI](https://blog.cloudflare.com/cloudflare-cf-cli-launch/)
- [Cloudflare RPC](https://developers.cloudflare.com/workers/runtime-apis/rpc/)

## Per-agent configuration and providers

```ts
import { v7 as uuidv7 } from 'uuid'

const { version, settings } = await env.AGENT_SERVICE.getConfig(agentId)
await env.AGENT_SERVICE.updateConfig(agentId, {
  requestId: uuidv7(),
  settings: {
    ...settings,
    model: { provider: 'xai', modelId: 'grok-4.3' },
    tools: ['current_time'],
  },
  expectedVersion: version,
})
```

Configuration is a sequence of immutable versions in the management database, read and written only
through `AgentService`. A new version takes effect from the agent's next turn, without a restart
or a deploy, even if the agent is busy when it is written; `getAgent` shows the desired and
applied versions separately until they converge. Two updates from the same version conflict:
exactly one succeeds. `rollbackConfig` writes an old version's content as a new version. The
default tool list for new agents enables `web_search`, `web_fetch`, `create_agent` (through
which the operator asks an agent in chat for a new agent and approves it on the approval card),
`mcp_registration`, and `send_outbox`;
explicitly apply `tools: []` to disable optional tools. Add tool implementations in `src/tools/` and register them
in `src/tools/index.ts`; agents enable registered tools by name.

`src/control-plane/models.ts` registers Pi's built-in providers and model catalogs. Provider credentials
are encrypted in the management D1 credential store; agents select a provider and model, not a credential ID.
There is no environment or local-file authentication fallback in the Worker.

For local development, `.dev.vars` contains only the encryption key (and any non-secret local
settings), never provider API keys:

```dotenv
CREDENTIAL_KEK_V1=...
```

Register API keys with `pnpm agent credentials add` using piped stdin or an explicitly supplied
shell environment variable, or use `pnpm agent credentials login --provider openai` (or
Settings > 認証情報 in the UI) for Sign in with ChatGPT. The CLI's `--key-from-env` is an explicit
registration input, not Worker environment authentication. Each provider has one credential, which
a new registration or login replaces; reads return only metadata. The CLI writes no auth.json. See
[Local agent CLI](docs/agents.md#local-agent-cli) for revocation and hidden OAuth redirect input.

Submission checks authentication for the selected provider. Provider/model IDs come from the
installed Pi catalog; updating Pi updates that catalog. Provider-specific reasoning levels and
runtime requirements still apply. Integration tests exercise
OpenAI and xAI with mocked model responses; other providers have not been tested
against live services.

## Chat: send and stream in one request

`AgentService.send(agentId, message)` returns an SSE byte stream. The DO attaches
its observer before admitting input, then emits `accepted` with `requestId` and
`submissionId`, a context `snapshot`, and the events of the run handling that
submission. The terminal `submission` event (`done` or `unanswered`) closes the
stream. `AgentSendEvent` describes these payloads.

While the input is queued, unrelated runs' generation events are filtered out.
Snapshots provide agent-wide context, including history and any current run;
they are state replacement events, not new output attributed to this request.
A Pi run can handle multiple inputs; those inputs share that run's events.

Use `send` in an integration that needs a dedicated response stream for one input. The shipped
workspace instead calls `sendMessage` for the receipt and observes the run on its existing merged
`EventSource`; it does not expose a POST route that streams a turn.

Retry the same request ID and content after disconnecting. A completed retry
returns `accepted`, a fresh snapshot, and its terminal receipt without running
the model again. Disconnecting releases the observer but does not cancel the
accepted input. Admission errors reject the RPC before a response stream is
returned; stream/runtime failures require reconnecting with the same request ID.

## Agent-wide observation without polling

`AgentService.subscribe(agentId)` and `Agent.subscribe()` return an SSE byte
stream over Cloudflare RPC. The first event is an atomic Pi `snapshot`, including
history, in-flight generation, active tools, and configuration. Subsequent named
events include `message_update`, `message_end`, `tool_execution_start`,
`tool_execution_update`, `tool_execution_end`, `submission`, and `run_end`.
Their JSON payload type is exported as `AgentEvent` from `@kodama/agents/protocol`.
This is Pi's experimental event contract, pinned by the package version.

A custom UI Worker exposing a single agent's stream could return this response after authenticating
the operator:

```ts
const stream = await env.AGENT_SERVICE.subscribe(agentId)
return new Response(stream, {
  headers: {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache',
  },
})
```

The shipped workspace merges its agents' streams on one authenticated same-origin route:

```ts
const events = new EventSource('/api/events')
events.addEventListener('agent', (frame) => {
  const { agentId, event } = JSON.parse(frame.data)
  updateWorkspace(agentId, event)
})
// On component teardown:
events.close()
```

Use this continuous stream for monitoring and state synchronization. `sendMessage` admits input
without waiting for output, for both the workspace and agent-to-agent delivery. The agents Worker
remains private and does not expose an unauthenticated HTTP event route.

Each connection owns an independent subscription. Canceling the response body
propagates through RPC and releases its Pi observer without canceling generation.
The stream stays open between turns. Slow readers apply backpressure; Pi replaces
an overflowing backlog with a new `snapshot`, so clients must handle snapshots
at any point. Reconnect after a disconnect or DO restart to receive current state;
there is no event-ID replay or exactly-once event delivery. Clear local state on a
replacement snapshot rather than appending its history. Active subscriptions keep
the DO active; this implementation does not use WebSocket hibernation.
