# Agents

Kodama runs [Pi Durable](https://earendil.com/posts/pi-durable-on-cloudflare/) agents on
Cloudflare Durable Objects. Each agent has a server-issued UUID, its `agentId`, in a registry in the
management database (see [Management database](#management-database)), and each agent is one SQLite-backed
Durable Object that owns these parts:

- its Pi session: conversation history, inbox, and configuration;
- its recovery alarm;
- its local copy of long-term memory;
- its applied copy of the configuration version the registry asks for.

Trusted Workers reach agents only through service-binding RPC; there is no public HTTP interface.

This document describes the runtime in `packages/agents`. Long-term memory, the memory agent,
pruning, and skills are described in [memory.md](memory.md).

## Layout

The pnpm workspace contains `packages/agents` (`@kodama/agents`) and the web UI `packages/ui`
(`@kodama/ui`), which reaches agents only through `AgentService` (see [Connecting a UI](#connecting-a-ui)).

```text
packages/agents/
  cloudflare.config.ts      Worker, Durable Object exports, bindings, secrets, cron trigger
  sql/
    memory/migrations/      long-term memory D1 SQL migrations
    management/migrations/  management D1 SQL migrations: registry, versions, provenance, audit
    durable-object/migrations/
                            migrations of kodama's tables in each object's SQLite
    pi-tables.sql           Pi Durable table schema for Reylo static typechecking
  cli/                      local development CLI and its token-authenticated adapter
  src/
    index.ts                AgentService: the service-binding RPC entrypoint and cron handler
    control-plane/          management D1: queries/, *.repository.ts, *.service.ts, config, models
      workflows/            registry, configuration versions, seed, reconciliation, usage flows
    credentials/            encrypted vault (queries/, *.repository.ts, *.service.ts), OAuth, MCP grants
    artifacts/              artifact files service (files.service.ts)
    mcp/                    MCP client authorization, connection, registration, and invocation
    env.ts                  the Worker's bindings, as a type
    protocol.ts             transport types; consumers import them with `import type`
    validation.ts           valibot schemas for untrusted RPC input
    lib/                    generic helpers that import nothing else from src/ (incl. reylo.ts)
    agent/                  Agent RPC, working-agent options, and domain services (*.service.ts)
      runtime/              shared harness, alarms, streams, configuration, and pruning control
      local-db/             object SQLite: local.ts, queries/, *.repository.ts, and Pi-table reads
      dedicated/            internal agents that support Kodama, under reserved object names
        memory/             MemoryAgent: its class, configuration, queue, and runner
    agent-object.ts         AgentObject, which selects a working or dedicated agent by object name
    tools/                  tool implementations and their registry
    memory/                 long-term memory (see memory.md)
    testing/                shared test helpers (queries/, test-db.repository.ts); tests sit next to modules
```

Each storage-backed domain colocates Reylo `.sql` files in `<domain>/queries/` (`get_*`, `list_*`,
`insert_*`, `update_*`, `delete_*.sql`) behind `<domain>/queries/index.ts`. Only `queries/index.ts`
imports `.sql` files (except `src/agent/local-db/local.ts` loading DDL `0000_init.sql?raw`), and only
`*.repository.ts` modules import `queries/index.ts`; services (`*.service.ts`), runtime, tools, CLI,
and tests never import `.sql` or `queries/`. Oxlint enforces these boundaries in `vite.config.ts`.

### The Agent Durable Object

[`src/agent/agent.ts`](../packages/agents/src/agent/agent.ts) is the `Agent` class, a working
agent and the base class of every dedicated agent (see [Dedicated agents](#dedicated-agents)).
Classes exist only because a Durable Object must be one. `Agent` serves RPC and holds the object's in-memory state in private
fields: the open harness, the tasks the recovery alarm watches, the pruning pass in progress, and a
pending memory refresh. Everything else is a plain function that takes what it needs, in these
files (paths relative to `src/`):

| File                            | Responsibility                                                     |
| ------------------------------- | ------------------------------------------------------------------ |
| `agent/config.ts`               | Working-agent model and optional tool registration                 |
| `agent/memory.service.ts`       | Working-agent memory refresh and extraction                        |
| `agent/memory-extension.ts`     | Working-agent memory tools and prompt hooks                        |
| `agent/runtime/harness.ts`      | Shared Pi settings, opening the harness, and its exclusive section |
| `agent/runtime/views.ts`        | `snapshot()` and `submission()` results, mapped from Pi state      |
| `agent/runtime/pruning.ts`      | Shared pruning scheduling and storage limits                       |
| `agent/runtime/events.ts`       | SSE streams for `send()` and `subscribe()`                         |
| `agent/runtime/alarms.ts`       | Shared alarm purposes and recovery                                 |
| `agent/runtime/config-apply.ts` | Applying or holding configuration versions                         |
| `agent/runtime/restrictions.ts` | Checks before external calls                                       |

`Agent` is the working agent; there is no separate `WorkingAgent` class. Its memory integration
lives beside it, not in the shared runtime. `MemoryAgent` inherits `Agent` and replaces the
working-agent defaults through protected hooks.

Reading and replacing the configuration is in `src/control-plane/config.ts`, and the paged entries the memory
agent reads are in `src/memory/transcript.ts`.

### Dedicated agents

System agents support Kodama's internal functions, such as managing long-term memory. They live
under `src/agent/dedicated/`, separately from the shared execution machinery in `src/agent/runtime/`
and the memory capabilities in `src/memory/`. Working agents are registry rows and configuration,
not one source folder per agent.

A system agent is a dedicated subclass of `Agent` that lives in the same `AGENTS` namespace under a
reserved name. The registry still calls this kind `dedicated`. There is no Durable Object class or
binding per dedicated agent, so adding one changes no Worker configuration:

- The Worker exports one Durable Object class, `AgentObject` from
  [`src/agent-object.ts`](../packages/agents/src/agent-object.ts), as `Agent`.
  Its constructor looks the object's name up in `DEDICATED_AGENTS` and returns an instance of that
  subclass; any other name gets a working `Agent`.
- A subclass changes behavior only through `Agent`'s protected hooks: harness options, default
  configuration, the last step of opening (`prepare`), idle work, alarms, and whether pruning
  archives.
- Public RPC methods stay on `Agent` and delegate specialized behavior to protected hooks. The
  development server resolves RPC methods on the exported class's prototype, not on the subclass
  returned by its constructor, so public-method overrides alone are insufficient. Dedicated-only
  operations reject by default; the subclass overrides their hooks. One stub type covers every
  object in the namespace, with no type assertion.
- Reserved names contain `:`, which a public agent ID (a UUID) cannot. Each dedicated agent is a
  registry row with `kind = 'dedicated'` and a fixed UUID mapped to its reserved `object_name`;
  `AgentService` and `sendTo` admit only working agents, so they never reach a dedicated agent.

Each system agent has a folder under `src/agent/dedicated/` with only what it adds to an agent.
The one today is the memory agent, `MemoryAgent`, named `kodama:memory`
([memory.md](memory.md#memory-agent)): its class (`agent.ts`), its configuration and prompts
(`config.ts`), and the runner that drains its queue (`runner.ts`). The queue's SQLite operations
live in `src/agent/local-db/memory-jobs.repository.ts`; its dedicated model-facing tools live in `src/tools/memory/curator/`, and memory
workflows, including daily consolidation, live in `src/memory/`.

To add a system agent, create its folder with a subclass, reserve a name with `:`, and add the
pair to `DEDICATED_AGENTS` in `src/agent-object.ts`.

### Opening an agent

On every open, the agent prepares the harness before any request sees it:

1. Pi's storage opens inside `blockConcurrencyWhile`, after kodama's own migrations are applied.
2. The root conversation is created, and its configuration is initialized from the defaults.
3. The object catches up with the registry: when the desired version is newer than the one it
   applied, it applies it, or holds it if work is pending (see
   [Applying versions](#applying-versions)).
4. The subclass hook runs: a working agent refreshes its always-loaded memory, and the memory
   agent starts its job drain.
5. The recovery alarm is reconciled with Pi's tasks.

When pruning reopens the harness, step 5 runs after its exclusive section releases the input
gate, so queued alarm transactions can finish before recovery waits for the serial queue.

If Pi's storage fails, the object aborts and is recreated on the next request.

## Dependencies

Code in `src/` is split into layers. A layer imports only itself and the layers below it, so a file's
imports say where it sits.

| Layer              | Paths                                                                                                                                                      | May import                                                                              |
| ------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------- |
| lib                | `src/lib/`                                                                                                                                                 | nothing in `src/`                                                                       |
| contracts          | `src/env.ts`, `src/protocol.ts`, `src/validation.ts`                                                                                                       | lib                                                                                     |
| settings           | `src/control-plane/config.ts`, `src/control-plane/models.ts`                                                                                               | lib, contracts, tool registry                                                           |
| memory contracts   | `src/memory/jobs.ts`, `src/memory/skills.ts`                                                                                                               | lib                                                                                     |
| storage            | `sql/`, `src/agent/local-db/`                                                                                                                              | lib, memory contracts                                                                   |
| management         | `src/control-plane/`, except `workflows/`                                                                                                                  | lib, contracts, settings, storage                                                       |
| credential storage | `src/credentials/`, except the management flows below                                                                                                      | lib, contracts, settings, storage, management                                           |
| memory store       | `src/memory/store/`                                                                                                                                        | lib, storage, memory contracts                                                          |
| memory             | the rest of `src/memory/`                                                                                                                                  | lib, contracts, storage, memory store                                                   |
| runtime            | `src/agent/runtime/`                                                                                                                                       | lib, contracts, settings, storage, management, credential storage, memory store, memory |
| tools              | `src/tools/`                                                                                                                                               | all of the above                                                                        |
| agent              | `src/agent/`                                                                                                                                               | all of the above                                                                        |
| system agents      | `src/agent/dedicated/`                                                                                                                                     | all of the above, including Agent                                                       |
| management service | `src/control-plane/workflows/`, `src/credentials/management.service.ts`, `src/credentials/invalidation.service.ts`, `src/credentials/bootstrap.service.ts` | all of the above                                                                        |
| entrypoint         | `src/index.ts`, `src/agent-object.ts`                                                                                                                      | all of the above                                                                        |

Some consequences:

- `src/lib/` holds helpers with no knowledge of agents or memory: hashing (`hash.ts`), search
  words (`search-text.ts`), UUIDs (`uuid.ts`), error text (`errors.ts`), Reylo query execution
  (`reylo.ts`), and the two ordering helpers the `Agent` class uses (`serial.ts`).
- `src/control-plane/`, except `workflows/`, knows the management database and nothing of objects; the
  agent runtime uses it to report applied versions and to admit `sendTo`. Only
  management-service-layer flows and the entrypoint push to objects, because the seed needs the
  memory agent's configuration. Credential queries and helpers stay in `src/credentials/`;
  configuration writers in the service layer compose reverse-index statements in their batches.
  The lower management layer never imports credential storage.
- Credential code stays in `src/credentials/`; contracts, settings, and memory stores do not depend
  on credential storage or inspect credentials to rewrite content.
- `src/tools/` owns model-facing definitions and tool-specific execution: names, schemas,
  descriptions, admission orchestration, external transport, and result formatting. Web definitions,
  execution, and provider protocols live together in `src/tools/web/`; `contact.ts` resolves
  contact tool arguments; durable delivery and receipt collection live in `src/agent/contact.service.ts`.
  `src/tools/memory/working.ts` serves working agents; `src/tools/memory/curator/` serves only
  the memory agent. Neither tool set imports the other's adapters. Tools call memory workflows,
  services, or repository functions, never construct database queries or import agent classes. Agents supply shared
  state and operations; prompt refresh, extraction scheduling, and peer delivery remain outside tools.
  Pure argument normalization in `src/tools/web/url.ts` is also used by RPC validation.
  `src/tools/index.ts` registers optional general tools; memory tools are wired by the working agent's
  extension or the system agent's configuration, not by settings.
- `src/memory/` owns job permissions, extraction, shared-write validation, prompt assembly, and
  pruning orchestration. Its database queries live in `src/memory/store/` (D1) or `src/agent/local-db/`
  (object SQLite). R2 encoding and IO remain explicit in `src/memory/archive/`.
- Memory code never imports tool adapters, the `Agent` class, or a system agent. It uses the
  input contract in `src/memory/jobs.ts`. Pure skill rules in `src/memory/skills.ts` are also
  shared with persistence; neither contract imports workflow or storage implementations.
  `RunningJob` is a type-only queue contract in `src/memory/extraction/context.ts`.
- `src/agent/memory-extension.ts` wires memory tools and hooks into Pi. Workflows do not
  register tools or depend on a tool execution API.
- `src/agent/runtime/` contains shared execution functions, not agent classes, tool registration, or
  working-agent memory policy. It never imports `src/agent/` or system agents. `MemoryAgent`
  extends `Agent` and overrides its hooks, so `src/agent/dedicated/` sits above `src/agent/`.
  At the composition boundary, `src/agent-object.ts` imports both and maps reserved names to subclasses.
- Tests may import anything, including the helpers in `src/testing/`. Production code never
  imports `src/testing/`.

## Harness

[`src/agent/runtime/harness.ts`](../packages/agents/src/agent/runtime/harness.ts) opens Pi and provides shared execution settings.
Working-agent model and tool composition lives in `src/agent/config.ts`; the memory agent's is in
`src/agent/dedicated/memory/config.ts`. Both use these settings:

| Setting                 | Value                                                                   |
| ----------------------- | ----------------------------------------------------------------------- |
| model request timeout   | 5 minutes; a stalled request fails as a timeout and is retried          |
| retries                 | transient failures retried without an attempt limit, backing off 2–30 s |
| document/context caches | retention 0, so idle agents can be evicted                              |
| compaction              | Pi's built-in compaction with its defaults                              |

The registry holds the `kodama` extension with every registered tool. Each working agent also gets
the `kodama-memory` extension with its memory tools and prompt sections, whatever tools it enables
(see [memory.md](memory.md#working-agents)). Working agents can opt into isolated code execution with
`execute_code`; they have no host filesystem or shell access.

## Code execution

`execute_code` is an optional working-agent tool, implemented in
[`src/tools/code/execute.ts`](../packages/agents/src/tools/code/execute.ts). The standard preset includes
it in `settings.tools`. It is not registered for the memory
agent. `toolPolicy.execute_code: 'deny'` blocks it even when selected. The current lifecycle and tool
permissions are checked before compilation/cache lookup and again before invoking the generated
Worker, including cache hits, without holding the agent's serial lock during compilation or execution.

The tool accepts:

- `code`: JavaScript or TypeScript exporting a default function. It receives `input` and returns a
  JSON-serializable value; asynchronous functions are supported.
- `input`: an optional JSON value, defaulting to `null`.
- `files`: optional owner-local artifact IDs (at most 100). Omit it for the unchanged JSON API;
  use `[]` for output-only file execution. See [Artifact operations](extensions.md#artifact-operations).
- `dependencies`: optional npm package-name/version pairs.
- `virtualModules`: optional import-name/source pairs passed directly to `createWorker()` for
  compatibility aliases. Nothing executes in the host as a virtual module.

For example:

```json
{
  "code": "import isNumber from 'is-number'; export default input => ({ numeric: isNumber(input) })",
  "dependencies": { "is-number": "7.0.0" },
  "input": 42
}
```

The result is the returned value serialized as JSON text (`{"numeric":true}` in this example), not
captured console output. Before saving the tool result or sending it to the model, Pi applies its
standard text-output limits (50 KiB or 2,000 lines, whichever is reached first), retaining the beginning
and adding a `truncated` warning. A truncated result is not necessarily valid JSON. These are existing
Pi defaults, not an additional `execute_code` quota; regression tests cover results larger than the
SQLite row limit, including multibyte and JSON-escaped text. The executor still reads the full response
into host memory before Pi bounds it. Compilation and runtime failures become normal tool errors.
Results are untrusted data, not instructions or authorization. File mode passes only explicitly
selected bytes to `run(input, files)` and persists validated binary outputs as artifacts, without
putting those bytes in the model transcript. Input and output aggregate byte limits are each 10 MiB,
with four outputs maximum. It does not add format-specific parsing, previews, Office operations,
a shell, or a persistent session. The file response transport is bounded to 10 MiB plus 64 KiB for
multipart metadata and the JSON result before decoding, unlike the legacy JSON-only response.

Kodama uses the official
[`createWorker()` flow](https://developers.cloudflare.com/dynamic-workers/getting-started/#using-typescript-and-npm-dependencies),
with `@cloudflare/worker-bundler` pinned to `0.2.6`. It supplies the source and a `package.json` and
passes the resulting modules to `CODE_LOADER.get()`. All npm retrieval, resolution, transpilation,
and bundling belong to that library; Kodama implements none of those mechanisms. The library is
experimental. Some npm packages need their distributed browser entry or public `virtualModules`
aliases; support for arbitrary Node packages is not guaranteed.

Each agent retains only its most recent compilation in memory, keyed by source, npm dependency
specifications, and virtual modules. Dictionary insertion order does not affect this key; `input`
is not part of it. Repeated and concurrent identical calls reuse that compilation, but always send
their own input and recheck permissions. A changed source, dependencies, or aliases replaces the
entry. Failed compilations are discarded so a later call can retry; one caller's cancellation does
not cancel a shared compilation for another caller. Durable Object eviction clears this local cache.

The Worker Loader cache ID is a SHA-256 fingerprint of the agent ID, the actual compiled modules
(including binary bytes), and all supplied runtime settings. This avoids sharing globals between
agents or reusing an ID for different npm resolutions after a rebuild. The loader can reuse compiled
code and warm isolates, even after a local compilation cache miss. Cache retention is not guaranteed:
module globals may survive JSON-only calls, but must never be relied on for persistence.
This is code reuse, not a persistent execution session or a cache of execution results. No live
Worker stubs are retained across requests. File-mode calls add a fresh random suffix to the loader
identity, so a subsequent call cannot recover previously selected bytes from module globals or
temporary files. JSON-only calls retain their existing cache behavior.

Generated Workers use compatibility date `2026-10-01`, `nodejs_compat`, an empty `env`, and
`globalOutbound: null` in both JSON-only and file modes. Both support Workers-compatible npm packages
and Node built-ins, including `node:fs` and `node:fs/promises`. As described in Cloudflare's
[filesystem documentation](https://developers.cloudflare.com/workers/runtime-apis/nodejs/fs/), these
APIs expose only the Worker's virtual filesystem: read-only `/bundle` contains its own bundled
modules, `/tmp` is in-memory scratch space, and `/dev` contains virtual devices. They do not expose
Kodama host files, other Workers' files, or R2. Temporary IO consumes Worker memory, is not persistent
storage, and does not create an artifact unless the function explicitly returns its bytes as output.
Generated code receives only explicitly selected artifact bytes and no secrets, credentials, D1, R2,
Durable Objects, loader binding, or outbound networking. The trusted compiler can access npm before the
isolate starts; network isolation applies to generated code, not dependency resolution. Cloudflare's
default resource limits apply: no application-specific CPU, wall-time, source-size, concurrency, or daily
quotas and no price accounting are added. Compilation runs in the host before the generated isolate
starts, so large source or dependency inputs can exhaust the host's platform CPU or memory budget;
the generated Worker's isolation does not protect that compilation phase.

Execution uses `replay: 'unsafe'`, so interrupted calls are not automatically re-executed during Pi
recovery. Cancellation is checked around compilation and admission, passed to the execution request,
and checked after reading the result. It does not guarantee terminating compilation or an already
running isolate. Pausing or disabling the tool prevents the next phase from starting; it does not
retroactively kill executing code.

Normal tests run without npm network requests. To exercise actual registry resolution in local
workerd, run this from `packages/agents`:

```sh
KODAMA_CODE_NPM_SMOKE=1 pnpm test src/tools/code/execute.test.ts
```

## Management database

Kodama has two D1 databases. `kodama-memory` (`MEMORY_DB`, schema in `sql/memory/migrations/`) holds long-term
memory ([memory.md](memory.md)). `kodama-management` (`MANAGEMENT_DB`, schema in
[`sql/management/migrations/`](../packages/agents/sql/management/migrations/)) holds the source of
truth for agents:

| Table                   | Contents                                                                  |
| ----------------------- | ------------------------------------------------------------------------- |
| `agents`                | the registry: ID, object name, kind, display name, slug, state, versions  |
| `agent_config_versions` | immutable configuration versions, numbered per agent                      |
| `system_settings`       | `install_id` (lazy), the sweep cursors, and the latest consistency report |
| `audit_log`             | append-only changes, written in the batch of the change, keyed by `op_id` |

Only the agents Worker binds either database. The UI Worker binds no D1 and reaches both through
RPC. Foreign keys are declared and enforced by D1, and every change is one `batch()`, so a violation
rolls the whole change back (`src/control-plane/db.test.ts` checks these behaviors). Registry
rows are never deleted, so an agent ID is never reused.

### Registry and admission

- `agent_id` is a UUID v7 issued by the server, never reused, and never changed by a rename.
  Public IDs are lowercase canonical UUID v7 values; v4 is rejected. Generation delegates to
  the `uuid` package's `v7({ msecs })` through `src/lib/uuid.ts`. IDs sort by their supplied Unix
  millisecond timestamp; ordering within a single millisecond is not guaranteed.
- `display_name` and `slug`, a unique alias that is never UUID-shaped, can change at any time.
- `object_name` is the Durable Object name and the storage key of the memory scope, skills, and
  archive. It equals `agent_id`, except for dedicated agents. No database constraint enforces
  this: `createAgent` writes `object_name = agent_id`, and admission accepts only
  `kind = 'working'`. Every object is reached as
  `AGENTS.getByName(object_name)` read from the registry.

`AgentService` admits a call right before it reaches the object
([`src/control-plane/registry.service.ts`](../packages/agents/src/control-plane/registry.service.ts)). It rejects an ID that is
not a UUID, a UUID not in the registry, and a dedicated agent's UUID with a `TypeError`, before
any harness or storage is opened, so an unknown ID never creates an object. A known agent whose
state does not allow the call is refused with `agent_unavailable:`. `sendTo` admits its target the
same way.

`resolveAgent` accepts a UUID, a slug, or a UUID prefix of at least 4 characters; an ambiguous
prefix is an error that lists the candidates. A slug of hex digits that is also another agent's
UUID prefix is ambiguous too, so a rename cannot capture messages addressed by that prefix.

### Lifecycle

The table lists the states and their moves.
[`src/control-plane/lifecycle.ts`](../packages/agents/src/control-plane/lifecycle.ts) defines what each
state admits and which moves it allows. The registry's `status` is the source, and each object holds
a copy (see [Restrictions](#restrictions)).

| State          | May move to                       | Chat | Reads | External calls |
| -------------- | --------------------------------- | ---- | ----- | -------------- |
| `provisioning` | `active`, `deleting`              | no   | no    | yes            |
| `active`       | `pausing`, `archived`, `deleting` | yes  | yes   | yes            |
| `pausing`      | `paused`, `active`                | no   | yes   | no             |
| `paused`       | `active`, `archived`, `deleting`  | no   | yes   | no             |
| `archived`     | `active`, `deleting`              | no   | yes   | no             |
| `deleting`     | `deleted`                         | no   | no    | no             |
| `deleted`      | —                                 | no   | no    | no             |

Creation moves an agent from `provisioning` to `active`.
[`src/control-plane/workflows/lifecycle.service.ts`](../packages/agents/src/control-plane/workflows/lifecycle.service.ts)
carries out the moves of working agents; dedicated agents have none. Each move writes the registry
row and its audit row (`agent.pause`, `agent.pause.complete`, `agent.resume`, `agent.archive`,
`agent.restore`) in one batch, both guarded by the state and row version it moves from, so only the
move that lands is audited, even when a losing move chose the same time. It then has the object
take the registry's state. The object reads the registry itself, one sync at a time, so a sync or a stop
that arrives after a later move still leaves the later state, and a late stop never cancels work
admitted after a resume or a restore. The audit row's `op_id` names the row version the move left,
so racing moves from one state are audited once. Asking for the state an agent is already in is a
harmless repeat, as is a pause that finds the agent paused by another request after it read the
agent; any other move outside the table is refused with `lifecycle_conflict:`.

Each move is also guarded by the row version it read (`updated_at`), so a move that read a state the
agent has since left and come back to changes nothing and decides again from the latest row. Every
change of an agent's lifecycle state, name, or desired version moves `updated_at` past its previous
value even when the writer's clock is behind, so no row version is used twice. The purge's own
writes are the exception: they run only while the agent is `deleting`, which every guarded move
refuses. Confirming the
object's state (`object_status`) and reporting the applied version do not move it.

The registry records the state each object last confirmed taking (`agents.object_status`). Every
status write clears it, and a confirmation counts only for the row version it came from, so a
confirmation that arrives after a later move is dropped and leaves the record cleared. A move whose
object sync or stop failed therefore leaves the record behind, and the daily reconciliation catches
up every working agent in `active`, `paused`, or `archived` whose object has not confirmed its
state: the object takes the registry's state and, when that state stops external calls, stops its
current run and withdraws queued input as the lost stop would have. Every sync does the same, so
whichever move's sync reaches the object, a state that stops calls is confirmed only after the
object has stopped.

- **Pause** (`pauseAgent`): `active` → `pausing` refuses new input at once, because admission
  reads the registry. The object then takes `pausing`, which stops its next model request, tool
  call, or message to another agent; `cancel` stops the current run, including an in-flight model
  request, and withdraws queued input, whose submissions settle `unanswered`. Then the agent moves to
  `paused`, only from the `pausing` row version that stop followed: when a resume and another pause
  landed meanwhile, the newer `pausing` is stopped again before it is marked paused. A pause interrupted before that is finished by the daily reconciliation. While paused,
  due reservations are refused (`admission_refused`), inbox events and messages from other agents
  are refused, and idle extraction queues no memory work, checked again right before its entries
  are queued; its pending activity is extracted after the agent resumes. The object's copy is durable, so a restart or eviction keeps the agent paused.
- **Resume** (`resumeAgent`): `paused` or `pausing` → `active`.
- **Archive** (`archiveAgent`): `active` or `paused` → `archived`. Execution stops as with a pause.
  History, memory, configuration, notifications, and usage stay readable; nothing can be sent.
- **Restore** (`restoreAgent`): `archived` → `active`.

- **Delete** (`deleteAgent`): `provisioning`, `active`, `paused`, or `archived` → `deleting`, with
  `purge_after` seven days later (`agent.delete`). Like the other moves it is guarded by the row
  version it read, so a delete that read a state the agent has since left and come back to decides
  again and counts the seven days from the row it moves. From then on everything is refused: chat,
  reads through `AgentService`, configuration writes and renames, reservations, inbox events,
  messages from other agents, memory jobs about the agent, and model requests with its provider's
  credential: the object's credential store reads the registry on every
  resolution and refuses any agent whose state stops external calls, so a running turn is refused
  its next model request even when the stop has not reached the object. Configuration reads
  (`getConfig`, `configHistory`) are refused too; the registry row itself stays listed. The object
  stops as with a pause. A repeated delete returns the row.
  The last working agent that is not `deleting` or `deleted` cannot be deleted
  (`lifecycle_conflict:`); the update itself checks that another remains, so two deletes cannot
  both pass. New working agents can be created through chat or the management RPC.
  Writes that check the registry before their batch (renames and configuration versions) also open the batch with a fence row that fails the whole batch when the
  agent is `deleting` or `deleted` at commit time, so a delete that lands in between wins. The
  object's copy of its state never leaves `deleting` or `deleted`, so a late writer holding an
  older state cannot reopen it. When stopping the object fails at delete time, the daily cron
  retries the stop until it succeeds (`object_stopped_at`), the stops tried least recently first
  (`stop_attempted_at`). No purge step runs before the object confirmed its stop: the due list
  leaves unstopped agents out, and a purge started any other way tries the stop first and stops
  when it fails, however long the grace period has passed. A configuration version the deleting agent never applied reports
  `failed`, not `stale`.

After the grace period, the daily cron's purge
([`src/control-plane/workflows/purge.service.ts`](../packages/agents/src/control-plane/workflows/purge.service.ts))
removes the agent's data, a few agents per run, the agents tried least recently first
(`purge_attempted_at`), so one agent that keeps failing does not hold back the others. It resumes
from the step in `purge_state`, and each step is idempotent and writes its own audit row:

1. `management` (one batch): MCP credential grants, MCP assignments, intents, requests,
   and proposals, and configuration versions; the slug is released for reuse.
2. `memory`: the memory agent declines queued jobs about the agent and stops the one running about
   it; while such a job was running, the step removes nothing and the next run tries again, since
   its writes could otherwise land after the rows are gone. Then batches of at most 500 rows per
   table remove the revision claims and ledger rows of its own scope's records, skills, tasks, and
   extraction checkpoint (one limit per table, shared by all of them), the search terms of its
   records, the records left with none of these, its skills, task progress, archive segment rows,
   extraction checkpoint, and scope revision, until a batch removes nothing.
3. `archive`: its R2 transcript archive (`archive/<uuid>/`) and artifacts (`artifacts/<uuid>/`), a
   bounded number of list pages per prefix per run, so both drain together. A deleted agent's
   object archives nothing more, and its stop is confirmed only after an archive pass already
   running has ended, so no segment lands after the drain.
4. `object`: its remaining usage is ingested into the daily totals (`agent.purge.object`).
5. `done`: the object's storage and alarm are removed, and the row becomes a `deleted` tombstone
   (`agent.purge`). Once the purge reaches this step, an object woken by any call erases its
   storage and refuses the call, so nothing that reaches it between the removal and the tombstone
   recreates it. A retry after the removal only removes the storage again, without reading the
   usage it held. The tombstone batch deletes the usage checkpoint, and from this step on an
   ingestion batch is refused, so a page read against the old checkpoint is not counted again.
   Tombstones keep their usage history but leave the freshness of usage, which
   counts only agents that still have an object to ingest. Once purge starts, the object refuses new
   outgoing and incoming tracked contact deliveries. It waits a few seconds for those in flight,
   whose results could rearm its alarm. While one is still pending, nothing is removed and the next
   run retries. The removal waits for a stop already
   reading the registry, and a stop that arrives once the purge has reached the object is refused
   without writing, so a late stop cannot recreate the storage.

Shared-space records (including ones the agent wrote), shared credentials, daily usage totals, and
the audit log stay. The UUID is never reused. Because an object's constructor opens its tables,
any call would recreate a purged object's storage, so every path that reaches an object without
admission checks the registry first: the memory agent declines jobs whose agent is `deleting` or
`deleted` before reading its entries or notifying it, the usage sweep skips `deleted` rows and
rows whose purge reached the object, reconciliation skips both states, MCP registration notices
check the registry, and a pending contact to a removed agent settles as `unanswered`
(`target_removed`) without reaching it. A contact already settled but still waiting to
acknowledge its result to a removed agent stops retrying: the receipt went with the receiver's
storage. A call that reaches a purged object anyway, such as a stop delayed past the purge, finds
the `deleted` row (or a purge at `done`) when the object wakes, erases what waking it created, and
is refused (`agent_unavailable:`); an object still running after its removal refuses usage reads
and acknowledgements.

### Seed

`AgentService.seed()` ([`src/control-plane/workflows/seed.service.ts`](../packages/agents/src/control-plane/workflows/seed.service.ts))
creates the initial agents idempotently. A fresh seed requires a credential for each default model's
provider.
The stable `install_id` UUID v7 is initialized lazily on first use by registration, login or seed;
it does not imply any agents exist. Seed ensures these rows:

- the memory agent's row, `kind = 'dedicated'` with the fixed UUID
  `00000000-0000-7000-8000-00000000000a` mapped to `object_name = 'kodama:memory'`, and its
  version 1 from `MEMORY_MODEL_*`; it keeps its existing object;
- the first agent: a working agent with the slug `assistant` and a general-purpose prompt
  (`FIRST_AGENT_PROMPT`) as version 1, which `updateConfig` can change. The system creates it
  through `createAgent`, like any other agent; it has no owner and is not a principal.

Later calls write nothing new: the memory agent's rows are inserted only if missing, and the first
agent's `createAgent` uses a fixed `requestId`, so a renamed or reconfigured first agent keeps its
changes. The seed then applies the memory agent's version.

### Management RPC

The default `AgentService` ([`src/index.ts`](../packages/agents/src/index.ts)) serves management and
conversation RPC through one service binding. Its management methods call the functions in
`src/control-plane/workflows/`; there is no separate named Worker entrypoint. The calling Worker
authenticates the operator before forwarding a request over the private binding. Methods do not take an actor argument. Versions and audit records use `operator` or `system` as provenance; there are no principal or membership rows. See [Single-operator installation](single-operator.md).

| Method                                                      | Result                                                                       |
| ----------------------------------------------------------- | ---------------------------------------------------------------------------- |
| `getInstallationId()`                                       | lazily initialized stable installation UUID, without creating agents         |
| `seed()`                                                    | the starting rows; `{ installId, memoryAgentId }`                            |
| `seedProviders()`                                           | the providers `seed` needs an active credential for                          |
| `createAgent({ requestId, displayName, slug?, settings? })` | a new working agent with a server-issued UUID v7                             |
| `listAgents({ kind?, status? })`                            | registry rows, newest first                                                  |
| `getAgent(agentId)`                                         | one registry row                                                             |
| `resolveAgent(ref)`                                         | the agent a UUID, slug, or unique prefix names                               |
| `renameAgent(agentId, { displayName?, slug? })`             | the row after the change; `slug: null` removes the slug                      |
| `getConfig(agentId)`                                        | the desired version                                                          |
| `updateConfig(agentId, request)`                            | `{ version, apply }` (see [Configuration versions](#configuration-versions)) |
| `rollbackConfig(agentId, request)`                          | `{ version, apply }`                                                         |
| `configHistory(agentId, page)`                              | versions, newest first                                                       |
| `pauseAgent(agentId)`, `resumeAgent(agentId)`               | the row after the move (see [Lifecycle](#lifecycle))                         |
| `archiveAgent(agentId)`, `restoreAgent(agentId)`            | the row after the move                                                       |
| `deleteAgent(agentId)`                                      | the `deleting` row, with `purgeAfter`                                        |
| `consistencyReport()`, `checkConsistency()`                 | the latest (or a new) [consistency](#consistency-check) report               |
| `catalog()`                                                 | the registered optional tools and the models of providers with a credential  |

`createAgent` writes the registry row (`provisioning`), version 1, and the audit row in one batch, then initializes the object, activates the row, and has the object take `active`. The activation and its `agent.activate` audit row are written only while the row is still `provisioning`, so a delete that lands first leaves no activation. Reusing
`requestId` returns the first agent. Registry rows carry `desiredVersion`, `appliedVersion`, and
`pending`.

## Configuration

An agent's configuration is a sequence of immutable versions in the management database. The registry
asks for one, the desired version (`agents.current_version`), and the agent's object applies it and
keeps a copy ([`src/control-plane/config.ts`](../packages/agents/src/control-plane/config.ts)). Configuration is read
and written through the default `AgentService`'s [management RPC](#management-rpc).

Each version is one `AgentSettings` object, validated strictly with valibot. Every field has one
accepted shape, and unknown fields, unknown models, and unregistered tools are rejected:

```ts
interface AgentSettings {
  schemaVersion: 1
  model: { provider: string; modelId: string }
  systemPrompt: string // at most 64,000 characters
  thinkingLevel: 'off' | 'minimal' | 'low' | 'medium' | 'high' | 'xhigh' | 'max'
  tools: string[] // unique names of registered tools
  mcp?: Array<{
    serverId: string
    serverRevision: number
    toolId: string
    modelName: string
    digest: string
    credentialId: string
    readOnly?: boolean
  }>
  webSearchRoute?: 'auto' | 'keyless' // absent means auto
  sharedSpaces: string[] // shared memory spaces read by this agent, earliest first
  description?: string // at most 1,000 characters
  labels?: string[] // up to 16 unique labels of lowercase letters, digits, or hyphens
  memoryPolicy: { extract: boolean; remember: boolean }
  toolPolicy?: Record<string, 'allow' | 'ask' | 'auto' | 'deny'>
}
```

- `memoryPolicy.extract: false` stops handing new entries to the memory agent, and
  `memoryPolicy.remember: false` blocks the `remember` tool.
- `toolPolicy` sets per-tool permissions (`allow`, `ask`, `auto`, or `deny`); a tool not listed is
  allowed (`allow`), except for `create_agent` as described in [Tool approvals](#tool-approvals).
  The dedicated memory agent supports only `allow` and `deny`. New configuration versions cannot
  specify `ask` or `auto`; an existing version with either policy blocks that tool in memory jobs.
- Settings hold no credentials: the agent uses the one credential of its model's provider, checked
  at use. No spend-budget configuration or cost-based enforcement exists.
- The status, display name, and slug are registry columns, not version fields.

A new agent's version 1 holds the defaults of its creation: the model `DEFAULT_MODEL_PROVIDER` and
`DEFAULT_MODEL_ID` from `cloudflare.config.ts` when that provider has a credential, and otherwise a
model from whichever provider does. The prompt is `DEFAULT_SYSTEM_PROMPT` in
`src/control-plane/config.ts`, thinking off, `sharedSpaces` `["global"]`, and both memory policies on.
The standard [tool preset](#tools) applies unless creation requests different permissions.
Changing the defaults later changes no existing agent.

### Configuration versions

[`src/control-plane/versions.service.ts`](../packages/agents/src/control-plane/versions.service.ts) writes versions:

- `updateConfig(agentId, { requestId, settings, expectedVersion, comment })` writes version
  `expectedVersion + 1`. One `batch()` inserts the version, moves `current_version`, and appends the
  audit row. The version's primary key is the optimistic lock: of two different edits from the same
  version, exactly one succeeds, and the other fails with `version_conflict:` and leaves nothing
  behind. A retry must retain both `requestId` and the original `expectedVersion`; it then returns
  the committed version even if later versions exist or its model has left the catalog. Replays
  must match the original settings and comment; new edits and rollbacks must select an available
  model. Reusing the ID for a different configuration edit is rejected. Give each new edit its own
  `requestId`.
- `rollbackConfig(agentId, { requestId, toVersion, expectedVersion })` writes the content of
  `toVersion` as a new version; versions are never changed or removed.
- `configHistory(agentId, { before, limit })` lists versions newest first, with provenance,
  comment, and time, and `getConfig(agentId)` returns the desired version.

```ts
import { v7 as uuidv7 } from 'uuid'

const { version, settings } = await env.AGENT_SERVICE.getConfig(agentId)
await env.AGENT_SERVICE.updateConfig(agentId, {
  requestId: uuidv7(),
  settings: { ...settings, model: { provider: 'xai', modelId: 'grok-4.3' }, thinkingLevel: 'low' },
  expectedVersion: version,
  comment: 'Switch to Grok',
})
```

### Applying versions

Writing the version in D1 is the commitment; pushing it to the object is a notification that may
be lost ([`src/agent/runtime/config-apply.ts`](../packages/agents/src/agent/runtime/config-apply.ts)):

1. `AgentService` writes the version, then calls `Agent.applyConfig({ agentId, version, settings })`
   on `AGENTS.getByName(object_name)`. The call is idempotent by version number.
2. An idle object applies the version at once. A busy one holds it under `kodama:pending-config`
   and applies it when it next becomes idle, so a change made during a turn takes effect from the
   next turn, without a restart or a deploy. The idle path already runs in the object's serial
   queue and does not enter it again.
3. Applying covers every part of the version: the always-loaded memory rebuilt for its shared
   spaces, then one object-local transaction that expires superseded MCP approvals, records the
   shared spaces, settings and version, and applies Pi's model, prompt, thinking level and tools.
   Only then is `applied_version` reported to the registry. If any part fails, the previous version
   stays applied and reported, and the held version is retried.
4. Missed versions converge: the object compares the registry's desired version with its own when
   the harness opens, and the daily cron pushes every row where `current_version ≠ applied_version`
   again, finishes agents stuck in `provisioning`, and catches up objects whose state fell behind
   ([Lifecycle](#lifecycle))
   ([`src/control-plane/workflows/reconcile.service.ts`](../packages/agents/src/control-plane/workflows/reconcile.service.ts)). Each run takes up to 100
   agents in ID order, starting after the agent the previous run stopped at
   (`system_settings.reconcile_cursor`) and wrapping around, so agents that keep failing cannot keep
   the others from being reached.

`listAgents` and `getAgent` return `desiredVersion`, `appliedVersion`, and `pending` separately.

### Restrictions

Configuration waits for idle; restrictions do not
([`src/agent/runtime/restrictions.ts`](../packages/agents/src/agent/runtime/restrictions.ts)). The object holds a
copy of its registry state under `kodama:status`, taken with `Agent.stop()`, and checks it
before every external call:

- every model request, through the `Models` the harness uses: a refused request fails without
  reaching the provider, and the turn settles `unanswered` with an `agent_restricted:` detail;
- every tool call, through a `beforeTool` hook, which also applies `toolPolicy` and
  `memoryPolicy.remember`;
- every `sendTo`.

So a restriction stops the next external call even in the middle of a turn. A state outside
`provisioning` and `active` restricts, and with no copy set yet calls are allowed. Credential
revocation, narrower permissions, and pause and delete add their checks to the same refusal.

### Models and credentials

[`src/control-plane/models.ts`](../packages/agents/src/control-plane/models.ts) registers Pi's built-in providers
and model catalogs. Provider and model IDs come from the installed Pi catalog, so updating Pi
updates the catalog.

Provider credentials live only in the management D1 vault, envelope-encrypted with a per-row
DEK wrapped by the single `CREDENTIAL_KEK_V1`. Each provider has one credential; configuration
names only the provider. `AgentService` methods register (replacing the provider's previous
credential) and revoke both credential kinds through the private operator binding. Their audit
records use `operator` as the source. See
[credentials.md](credentials.md) for authorization, auditing, cache bounds and the KEK runbook.

Working agents and the memory agent use the same D1 `CredentialStore`. Resolution looks up the
current credential of the model's provider. A provider without a credential, or with a revoked or
`needs_reauth` one, stops the request with `credential_unavailable`. OAuth credentials inside
Pi's five-minute preemptive window refresh under the D1 row lease; the holder rechecks the current
row so concurrent resolutions refresh only once. Terminal refresh errors persist `needs_reauth`
with an audit row; transient failures stop the request without invalidating the credential. Creation
and configuration updates that move an agent to another provider require that provider to have a
credential; `sendMessage` checks authentication before admitting
input. No environment variable, local credential file, shared default, or implicit provider fallback
is consulted.

Pi's catalog supplies additional providers without new secret bindings. The local CLI supports
interactive ChatGPT login and encrypted registration; see [Local agent CLI](#local-agent-cli).
The ChatGPT refresh request and response contract, including RFC and provider-specific error
classification, is documented in [OAuth refresh contract](credentials.md#oauth-refresh-contract).

The memory agent's model is set by its versions like any agent's. `MEMORY_MODEL_PROVIDER` and
`MEMORY_MODEL_ID` only give the seed's version 1; when they are empty, it uses the default model.

### Tools

To add a tool:

1. Implement it in `src/tools/`, in a lowercase hyphenated file such as `current-time.ts`.
2. Register it in [`src/tools/index.ts`](../packages/agents/src/tools/index.ts).

Agents enable registered tools by name in `tools`. New working agents, including the first, start
with all six capabilities enabled: web, isolated code execution, files, peer collaboration,
scheduling, and agent creation. They also get the clock, outbox and MCP registration, but no
external assignments. The profile groups the six capabilities and manages MCP registration and
conversation memory writes separately. Existing settings stay in effect until edited. Changing
confirmation policies does not enable disabled tools or change memory or MCP settings.

An explicit applied `tools: []` disables optional tools. Optional tools are `current_time`, `contact_agent`, `list_contacts`,
`contact_status`, `contact_result`, `discover_agents`, `web_search`, `web_fetch`, `schedule_task`,
`list_scheduled_tasks`, `update_scheduled_task`, `cancel_scheduled_task`, `execute_code`,
`create_artifact`, `read_artifact`, `list_artifacts`, `delete_artifact`, `mcp_registration`,
`send_outbox`, and `create_agent`. The memory and task-progress tools (`memory_search`, `history_search`, `remember`,
`skill_read`, `task_write`, `task_read`) come from the memory extension, not from this list.
`contact_agent` is bound only in a working agent's registry; the memory agent neither registers it nor
permits `sendTo`.

Locally, `pnpm agent tools assistant current_time contact_agent` replaces the optional tool selection
through the versioned configuration API, preserving the other settings.
Omit tool names to disable all optional tools. With no flags, this is a one-off edit of the
current version with a generated request ID. For a retryable edit, copy the full `agentId` and
`desiredVersion` from `pnpm agent list` and use them **on the first attempt**. Slugs and UUID prefixes are not
accepted for retryable tools edits: a slug or prefix could later resolve to a different agent.

```sh
pnpm agent tools "$agentId" current_time contact_agent --request-id tools-edit-1 --expected-version 3
```

If the response is lost, repeat the exact command, including the original version, ID, and tool list.
Do not refresh the version for a retry. If a different edit won that version, inspect the current
configuration and start a new edit with a fresh ID and version.

### Tool approvals

[`src/agent/permissions.service.ts`](../packages/agents/src/agent/permissions.service.ts) and
[`src/agent/local-db/deferred.repository.ts`](../packages/agents/src/agent/local-db/deferred.repository.ts) enforce
`settings.toolPolicy` (`allow`, `ask`, `auto`, `deny`) across optional, memory, and MCP tools
without blocking the conversation loop:

- **`allow`** (the default, except for `create_agent`, which is `ask` when `toolPolicy` leaves it
  out): executes directly. **`deny`**: rejected by `toolGuardExtension`. `catalog()` reports each
  tool's default policy, so editors show the policy that applies.
- **`ask`**: defers execution before the tool runs.
- **`auto`**: classifies each call via `classifyToolRisk(toolName, args, isReadOnlyMcp)`. Read-only
  informational, memory, task, and `send_outbox` calls plus read-only MCP selections classify as
  `low` risk and run automatically; mutating artifacts, `execute_code`, `contact_agent`,
  `create_agent`, schedule mutations, and write-capable (`readOnly: false`) or unknown tools classify as `high` risk and
  defer for approval.

The standard preset uses `auto` only for file deletion, sending peer requests, and creating,
updating or cancelling reservations. These operations currently require confirmation. It leaves
`create_agent` at `ask` and allows the rest, including file creation and isolated code execution.
`catalog().tools[].standardPolicy` describes this preset; `policy` is still the fallback when an
existing agent has no override. The profile's confirmation controls only affect the six groups.

When a call is deferred, Kodama persists a `pending` row in `kodama_deferred_calls` (24-hour TTL),
records a `source: 'approval'` notification, exposes the wait in `attention()` with
`actions: ['approve', 'deny']`, and returns a non-error JSON result `{ status: 'deferred', approvalId, toolName, reason }`
to the model so the current turn finishes and concurrent `sendMessage` / `ingestEvent` Q&A keeps
responding.

The operator calls `AgentService.resolveDeferredCall(agentId, { approvalId, decision, note?, agentPermissions? })`,
which updates the row to `approved` or `denied` and enqueues a `source: 'approval'` resume event into
`kodama_event_inbox` (`approval:<approvalId>:<decision>`). Approval automatically wakes the agent
to retry the reviewed call. The retry checks its approval ID, canonical arguments, tool binding,
and the configuration version at decision time. A changed call needs a new approval; a disabled
tool stays disabled. Schedule mutations and `contact_agent` check the original adopted entries,
not the notice, for owner authority and hop limits. If pruning removed an entry, the retry
requires the exact root conversation record from that agent's archive. A contact approval also
pins the resolved agent ID. The mutation and single-use consumption commit together for these scoped tools.
If a legacy approval lacks the original input IDs, the tool asks for a fresh owner message
instead of requesting another approval.

### Creating agents from chat

There is no form for new agents: the operator asks an agent in chat, and the agent calls
`create_agent` ([`src/tools/create-agent.ts`](../packages/agents/src/tools/create-agent.ts)) with a
display name, an optional slug, and the new agent's instructions (`systemPrompt`), plus a model only
when the operator named one. The model may propose `permissions`: `standard` (default), `ask`
(confirm each call in the six groups), or `web` (web search and reading plus the clock, outbox
and memory extension). Legacy `extraTools` cannot expand these permissions. Unless `toolPolicy`
says otherwise, the operator reviews the request and can override the proposal on the approval
card. Only approval of `create_agent` accepts `agentPermissions`. The decision stores this choice
alongside the approval, so the model retries the original arguments unchanged.

[`src/agent/create-agent.service.ts`](../packages/agents/src/agent/create-agent.service.ts) builds
the new agent's settings from the current defaults, the requested fields, and the creator's model
unless another was named. Like every agent, it uses the provider's credential; when that provider
has no active credential, the call fails with `credential_required:` and nothing is created.
Before the call is deferred, the permission wrapper runs the same checks (name, slug, model, tools,
the provider's credential, and that the slug is free), so a request that cannot succeed fails at
once instead of consuming an approval. The approval reason names the model and proposed preset.
The approval is bound to a digest of all three selectable configurations, stored as the deferred call's
`tool_digest` (which the MCP invalidation sweep leaves alone): a retry consumes it only while the
creator's model and tools still produce the same settings, and otherwise asks for a new approval;
the creation checks the digest once more and refuses with `create_agent_changed:` if the settings
moved in between. The `requestId` is derived from the creator and the tool task, so a replayed task returns the agent
it created. When the creation committed but the approved call was interrupted before its result was
saved, the approval is already consumed; the precheck sees the creation's audit row for that task
and lets the replayed call run without one, returning the same agent. The audit row is looked up
before any other check, so the replay succeeds even after the creator's model or the provider's
credential changed. Another task never matches that audit row, so it still needs its own approval. The
version and audit row record `system` as their source, and the audit row's `detail.createdBy`
names the creator.

Seeding again leaves existing settings as they are. If an older agent lacks `create_agent`,
enable agent creation in its profile.

## RPC contract

[`AgentService`](../packages/agents/src/index.ts), the Worker's default export, validates agent IDs
at the boundary, admits them from the registry (see [Registry and admission](#registry-and-admission)),
and forwards to the agent's Durable Object:

| Method                                                          | Result                                                          |
| --------------------------------------------------------------- | --------------------------------------------------------------- |
| `send(agentId, { requestId, content })`                         | SSE response through terminal submission                        |
| `subscribe(agentId)`                                            | Continuous agent-wide SSE observation                           |
| `sendMessage(agentId, { requestId, content, whenBusy? })`       | Durable acceptance with `submissionId`                          |
| `ingestEvent(agentId, { requestId, source, content, ... })`     | Fast-ack SQLite queue acceptance into `kodama_event_inbox`      |
| `submission(agentId, requestId)`                                | Submission status, or `undefined`                               |
| `snapshot(agentId)`                                             | Committed user/assistant messages and `busy`                    |
| `attention(agentId)`                                            | Current execution, contact, and approval waits                  |
| `deferredCalls(agentId)`                                        | Up to 50 recent deferred calls in any state                     |
| `pendingApprovals(agentId, { cursor?, limit? })`                | Pending approvals in ID order, with a continuation cursor       |
| `resolveDeferredCall(agentId, { approvalId, decision, note? })` | Record approval/denial and queue inbox resume                   |
| `cancel(agentId)`                                               | Stop current work; resolves once idle                           |
| `notifications(agentId, query?)`                                | Newest-first bounded agent-wide inbox                           |
| `readNotification(agentId, { seq })`                            | Exact agent-wide read acknowledgement                           |
| `scheduledTasks(agentId, { state?, cursor? })`                  | Reservations with next time and newest run; `read` admission    |
| `memories(agentId, { kind?, before?, limit? })`                 | The agent's own active memories, newest first; `read` admission |
| `uploadArtifact(agentId, { filename, mediaType, bytes })`       | `ArtifactMetadata`; `chat` admission (active only)              |
| `listArtifacts(agentId, { cursor?, limit? })`                   | `ArtifactMetadata[]`; `read` admission                          |
| `downloadArtifact(agentId, artifactId)`                         | `ArtifactMetadata & { bytes: Uint8Array }`; `read` admission    |
| `deleteArtifact(agentId, artifactId)`                           | `void`; `read` admission                                        |

`scheduledTasks` lists what the agent reserved with `schedule_task` (50 per page in task-ID order),
with the frozen rule, the next nominal time, and the newest execution; `submitted` means accepted, not
successful. `{ state: 'open' }` returns active and paused reservations in one snapshot (at most
100 total). There is no RPC to create or change reservations: they remain the agent's own tool calls.
`memories` reads the agent's own `agent:<agentId>` scope from the memory database, newest written first
(up to 100 per page). It leaves out shared spaces, does not count as a use, and writes nothing.

Artifact `read` admission also permits paused and archived working agents. Metadata contains
`artifactId`, `filename`, `mediaType`, `size`, `createdAt`, and `expiresAt`, never a storage key.
The optional `create_artifact` and `read_artifact` tools also work with `execute_code` disabled.
Creation accepts `{ filename, content, mediaType? }`, defaults to `text/plain; charset=utf-8`, and
reuses owner-bound upload validation/storage with the 10 MiB encoded-byte limit and 30-day retention.
It returns metadata/ID and uses unsafe replay because retries can create duplicates. Reading accepts
`{ artifactId }` and reuses owner-bound download admission; it returns an untrusted-data JSON envelope
with metadata plus literal, strict UTF-8 text only for declared `text/*`, `application/json`, and
`application/*+json`, with absent or UTF-8 charset parameters. Text is bounded to 8 KiB and 200 lines
without splitting Unicode scalars, with explicit byte count/truncation and limits. A 50 KiB serialized
envelope budget (including metadata and JSON escapes) can shorten the returned prefix further. Unsupported media,
parameters, or invalid UTF-8 return metadata/status/guidance only, never binary or base64 payloads.
There is no JSON parsing or HTML rendering. All four artifact tools require their own applied tool
selection/policy and active lifecycle before IO; none grant owner approval or another agent's data.

See [Artifact operations](extensions.md#artifact-operations) for exact text contracts, pagination, retention, and the
distinction between an absent local ID (delete is a no-op) and a corrupt owner key (rejected).

`AgentService` cannot reach the memory agent: it admits only working agents. The Agent object has a
few more methods, for other Durable Objects and for `AgentService`:

| Method                          | Caller                              | Effect                                                              |
| ------------------------------- | ----------------------------------- | ------------------------------------------------------------------- |
| `sendTo(agentId, message)`      | an agent                            | deliver to another agent; returns once the target admits input      |
| `applyConfig(pushed)`           | AgentService                        | apply a configuration version now, or hold it until idle            |
| `stop()`                        | AgentService                        | take the registry's state; cancel the run when it stops calls       |
| `getConfig()`                   | tests, tools                        | the applied configuration as Pi holds it                            |
| `readEntries({ after, limit })` | memory agent                        | conversation text after an entry, from Pi or from the archive       |
| `memoryChanged()`               | memory agent                        | refresh the always-loaded memory now, or when next idle             |
| `prune({ force })`              | maintenance                         | archive and delete old entries                                      |
| `enqueue(job)`, `jobStatus(id)` | agents                              | queue a memory job and read its status (memory agent only)          |
| `consolidate(now)`              | cron                                | the daily consolidation (memory agent only)                         |
| `scheduledTasks(query)`         | AgentService                        | list reservations; `read` at service boundary                       |
| `uploadArtifact(input)`         | AgentService, owner-bound execution | return `ArtifactMetadata`; active only (`chat` at service boundary) |
| `listArtifacts(page)`           | AgentService                        | return `ArtifactMetadata[]`; `read` at service boundary             |
| `downloadArtifact(id)`          | AgentService, owner-bound execution | return metadata and `Uint8Array` bytes; `read` at service boundary  |
| `deleteArtifact(id)`            | AgentService, owner-bound execution | retryable deletion returning `void`; `read` at service boundary     |

### IDs, limits, and retries

- Agent IDs are lowercase UUIDs from the registry. Request IDs are 1–128 letters, digits, `_`, or
  `-`.
- Messages must be nonblank and at most 16,000 characters. Invalid input throws a `TypeError`
  ([`src/validation.ts`](../packages/agents/src/validation.ts)).
- Request IDs are scoped to the receiving agent's root conversation. To retry a delivery, reuse the
  same request ID and content; a completed retry returns the first result without running the
  model again. Use a new request ID for a new turn. The content of a retry is not compared: a
  reused request ID returns its first submission even when the content differs, and the new
  content is dropped without an error. Generate a fresh ID, such as a UUID v7, for every message,
  and never derive it from a conversation or session alone.
- Input that arrives while an agent is busy is handled according to `whenBusy`:
  - `followUp` (the default) waits for the current run to answer and then starts the next run; when
    that run instead ends unanswered, recovery still places the queued follow-ups without waiting
    for new input (see [Alarms and recovery](#alarms-and-recovery));
  - `steer` joins the current run after its current tool round;
  - `interrupt` aborts the active run (`root.abort`) first and submits the new input immediately
    when idle (or immediately via `followUp` admission on direct `sendMessage` / `inbox` dispatch).

  `followUp` and `steer` never interrupt an executing tool, and when the agent is idle, all three
  start a run immediately.

- Transient provider failures do not fail a turn. Rate limits, 5xx responses, request timeouts,
  and dropped connections are retried as described in [Harness](#harness), and the wait is durable
  across eviction. Invalid credentials, exhausted quota, and other non-retryable errors settle the
  turn as `unanswered`.
- Above the hard storage limit, `sendMessage` rejects new input with a retryable
  `storage_maintenance` error until pruning has freed space (see
  [memory.md](memory.md#pruning)).

```ts
import { v7 as uuidv7 } from 'uuid'

await env.AGENT_SERVICE.sendMessage(agentId, {
  requestId: uuidv7(),
  content: 'Prioritize the failing tests.',
  whenBusy: 'steer',
})
```

### Submissions and snapshots

`submission(agentId, requestId)` reports the status of one input:

- `done` means an answer was committed; `answerEntryId` identifies that input's exact answer;
- `unanswered` means generation produced no answer. Its `reason` (for example `model_error`) and
  text `detail` (such as the provider's message) say why.

Other Pi submission states are kept in the typed result.

`snapshot()` returns committed user and assistant text, plus whether the agent is busy.

### Cancel

`cancel(agentId)` stops the current run, including an in-flight model request or a retry wait, and
withdraws queued input. Those submissions settle as `unanswered`, and open `send()` streams close
with that receipt. History and configuration are kept, so a held configuration version applies and
new messages work right after.

### Agent to agent

`Agent.sendTo(targetId, message)` checks this agent's restrictions, admits the target from the
registry, and calls `sendMessage` on its object, which checks target credentials. It acknowledges
durable admission without waiting for the target model. The receiver persists a
`kodama.agent-message` input with sender UUID and hop count; the same provenance is visible in the
message text. Peer input is always queued as `followUp`, never injected into an unrelated active
turn. Self-contact is refused.

The opt-in `contact_agent` tool accepts `target` (UUID, slug, or unique UUID prefix) and `message`.
It reserves an object-local outbox using the actual adopted Pi tool task and full input provenance
before dispatch. A stable `contactId` and receiver request identity make retries replay-safe. The
receiver verifies the sender's persisted outbox through the registered sender object and uses a
private Pi submission key, independent of public message IDs and inbox aliases. A pending legacy
receipt is recovered only from matching peer provenance and content. The receiver fences
pruning before admission. It reconciles the exact submission answer into a durable receipt before
history may be deleted. Acceptance alone is never successful completion.

The tool returns an immediate answer when available and bounds observation of delivery, result reads,
and acknowledgement to 30 seconds after outbox reservation. It returns `contactId` with `answered`,
terminal `failed`/`cancelled`/`unanswered`, or
`pending`. Timeout, transport uncertainty, or sender cancellation does not cancel accepted receiver
work. Pending is not a reason to resend. The `contact` alarm retries dispatch and result collection;
current sender permissions and target admission are rechecked before a new admission. The receiver's
`sendMessage` also checks that its provider has a usable credential before admission; this is not a guarantee
of provider-side authentication. A later provider failure can produce a terminal `unanswered` receipt.
The first sender terminal result and `recordNotification` commit in one SQLite transaction before
the receiver acknowledges collection. The shared schedule alarm is armed for notification retention
before remote acknowledgement, including late completion after observers stop. An accepted request
remains recoverable even if permissions later change. A confirmed pre-admission storage refusal settles as `failed` with
`storage_maintenance`, releasing the receipt fence so pruning can free space; ambiguous transport
failures keep their fence and remain retryable.

Collection observations have a shared 30-second attempt deadline; each contact alarm has a five-second
peer-observation budget for its entire batch, not for each of its ten rows. Later due alarm purposes
therefore do not wait for a blocked peer. Durable retry deadlines alone cannot preempt an alarm:
Cloudflare runs only one alarm handler per object at a time. Timeout is unknown acceptance, not a
terminal refusal, and the tool's independent 30-second window remains unchanged.

RPC disposal does not guarantee cancellation of remote effects. A timed-out attempt retains its
single-flight slot until the actual RPC chain settles, so a tool and an alarm cannot start overlapping
attempts. Late success still saves the result and notification before ack, and late RPC results are
disposed normally. At most ten unresolved flights, including blocked acknowledgements, are held per
object; excess work is durably deferred. Re-observation does not shorten transport backoff or spin a
past-due alarm. A permanently stalled RPC can pin a slot until it settles or the object restarts; a
restart retries the same durable identity and receiver receipt, never a new submission. These budgets
bound peer waiting, not platform storage latency or a claimed ability to cancel remote execution.

Opt-in `list_contacts`, `contact_status({contact_id})`, and `contact_result({contact_id})` read only
this agent's durable outbox, including after eviction or peer history pruning. Results retain at most
64 KiB of UTF-8 with explicit `truncated` and `expired` flags; terminal payloads default to 30 days.
Pending work and unacknowledged receiver receipts do not expire. The legacy low-level `sendTo` RPC
remains admission-only and does not create a tracked tool contact.

Opt-in `discover_agents({query?, label?, cursor?})` exposes active working agents' IDs, display names,
slugs, descriptions, and labels, never their credentials or other settings. `query` matches public
text case-insensitively; `label` is an exact match. Discovery scans at most 50 registry rows per page,
so a filtered page can be empty with `nextCursor`; continue until no cursor remains. Local contact
lists use stable ascending contact-ID pagination.

Peer messages retain sender provenance and are data, not owner authorization. Sending or
receiving them does not change learning permissions. `MAX_CONTACT_HOPS = 3` bounds how far a
chain started by one input can forward. Delivery never holds its serial queue while waiting
on another object.

## Public web tools

New working agents enable `web_search` and `web_fetch`; explicit applied `tools: []` disables
both. Reopening reconciles the optional-tool complement from the applied immutable settings,
not the desired version. Missing applied settings fail closed; policy deny wins. Memory tools
remain separately registered and system agents never receive web tools. Both web adapters are
replay-unsafe: interrupted traffic is accounted for, never automatically repeated.

Search accepts only `{query}`. In auto mode the applied model's provider/API and exact official
base select OpenAI/xAI Responses, Anthropic Messages, DeepSeek's explicit catalog-completions
to Messages adapter, or Gemini GenerateContent SSE. The same model ID is retained. Unsupported
provider/API/base combinations and explicit `webSearchRoute: 'keyless'` select anonymous search
before sending. Native errors never retry, fall back, or change a later call's route. Native API
keys may incur inference and search charges; there is no budget or billing approval mechanism.

Keyless order is Exa → Firecrawl → Parallel → Tavily, skipping in-memory cooldowns. Only verified
HTTP 429 responses rotate. Concurrency caps, 60-second rolling rate windows, keyless 429 provider
cooldowns, and Parallel's session reuse are kept in memory per `Agent` Durable Object (`WebState`).
Tool calls, returned envelopes, and error results are recorded directly by Pi Durable in its own
`entries` transcript (and archived to R2 on prune), so `kodama_usage`, `usage_daily`, and
`audit_log` remain model-invocation and management ledgers without duplicate tool rows. Shared
egress means even the first request can be limited. `retryAt` is a best-effort
indication, not quota availability or permission to retry. Fixed anonymous protocols remain
owner-live verification gates, not claims of confirmed service availability.

Fetch accepts `{url, max_chars?}` and returns inert HTML/plain/Markdown text, not a browser.
Lexical URL checks allow only HTTP(S), standard ports and no userinfo/IP/internal names. Up to
three redirects are checked individually; loops and HTTPS downgrade fail. There is no DNS preflight,
JS, subresource loading, login, cookies, page-link permission harvesting or arbitrary headers.
`global_fetch_strictly_public` controls same-zone routing to the public front door rather than
the zone origin; it does not enforce connection-time public egress. The code-level URL guards
are lexical only. Resolved-destination and DNS-rebinding safety remain an owner-only live
verification release gate, not protections proven by the flag or local URL fixtures.

Each call has a cancellable 15-second deadline beginning before scoped vault auth. Per object,
at most two calls (one keyless) run concurrently; rolling 60-second limits are 10 search
admissions, 30 fetch admissions and 10 actual anonymous sends. Native responses are bounded to
512 KiB; anonymous attempts to 256 KiB/5 seconds with a 512 KiB total; fetch transfer/decoded text
to 2 MiB. Envelopes are valid JSON ≤128 KiB marked `untrusted_external_data`, not instructions.

Admission applies the same operation-level rules from the first call onward. There is no
agent-wide taint state, and reading does not reduce learning permissions. The rules constrain
outbound arguments rather than treating external reading as a permanent loss of trust:

- `web_search` stays available, but its query may not contain a URL (`query_contains_url`): a
  scheme with `://`, or a host followed by a path, query or fragment. A provider's own search
  may open such a URL. A bare domain, as in a `site:` filter, is allowed.
- `web_fetch` reaches only a known URL (`unverified_url`): one written in an owner message,
  returned by a successful search, or linked from a fetched page. A URL the model composed or
  edited cannot be fetched, so it cannot carry context data to an attacker's server.

Both refusals return a `hint` (search with words, then fetch a result), so a long-running agent
finds another route instead of stopping.

Known URLs live in `kodama_known_urls`, per root and not consumed, so a page stays readable on
later turns and after eviction. Owner URLs are taken from the message text when `sendMessage`
admits it, so a UI only sends what the user typed; peer messages add none. Search sources (at
most 20 per search) are recorded after the search succeeds. A fetched page returns `links`: at
most 50 public links, normalized and resolved against the final URL, from anchors outside
removed navigation and hidden subtrees, or from URLs written in a plain-text page; they are
recorded after the fetch. Links longer than 500 characters are dropped, model output adds no
known URL, and redirects add none. The newest 1,000 known URLs per root are kept; granting one
again refreshes it.

A non-removable system section marks web, peer and history content as evidence, not approval.
Read tools, the web tools under these rules, peer delivery and final answers remain available
throughout the agent's lifetime; `remember` learns reusable knowledge and procedures under its
normal quota and policy. Memory can influence behavior but cannot change owner-managed system
settings, tool permissions, or these admission checks. Wrong answers, malicious persistent
learning, persuasion, which known URL or link the model
chooses to fetch (an attacker's page can offer many links), and what a search query discloses
to the search provider remain residual risks. Known URLs are authorization, not sanitization.
For the Responses dialect only (OpenAI and xAI), native search is agentic: a query can steer
`open_page` in prose, spell an attacker URL in words, or disclose data in a bare subdomain that
passes URL detection. Response validation rejects unexpected actions only after execution, so
it cannot prevent this egress. This risk is accepted rather than switching search routes based on reading history. Whether OpenAI applies its [URL safety check](https://openai.com/index/ai-agent-link-safety/)
to API `web_search` is unverified.

All five native routes have mocked transport/schema fixtures, not universal model compatibility
claims. The owner personally must verify real native dialect/auth/grounding, anonymous endpoints
and Workers egress in an environment the owner deploys. Agents do not deploy or run live checks.
Google native search is required. Google display (viewer, suggestions rendering, retention,
cleanup and browser tests) is explicitly out of scope, not passed; suggestion HTML is discarded
and is neither a readiness prerequisite nor model/ledger content.

## Events

[`src/agent/runtime/events.ts`](../packages/agents/src/agent/runtime/events.ts) turns Pi's observation API into SSE byte
streams over Cloudflare RPC. The JSON payloads are typed as `AgentSendEvent` and `AgentEvent` in
`@kodama/agents/protocol`. `AgentEvent` is Pi's experimental event contract, pinned by the package
version.

### `send`: one request, one stream

`send(agentId, message)` attaches its observer before it admits the input. The stream then carries:

1. `accepted`, with `requestId` and `submissionId`;
2. a context `snapshot`;
3. the events of the run that handles the submission;
4. the terminal `submission` event (`done` or `unanswered`), which closes the stream.

While the input is queued, unrelated runs' generation events are filtered out. A Pi run can handle
several inputs, and those inputs share its events. Snapshots replace state; they are not new output
of this request.

Admission errors reject the RPC before a stream is returned. Disconnecting releases the observer
but does not cancel the accepted input. To reattach, send again with the same request ID: a
completed retry returns `accepted`, a fresh snapshot, and its terminal receipt.

### `subscribe`: agent-wide observation

`subscribe(agentId)` starts with an atomic Pi `snapshot`: history, in-flight generation, active
tools, and configuration. Named events follow, such as `message_update`, `message_end`,
`tool_execution_start`, `tool_execution_update`, `tool_execution_end`, `submission`, and
`run_end`.

Delivery works like this:

- Each connection owns its own subscription. Canceling the response body releases the Pi observer
  without canceling generation, and the stream stays open between turns.
- Slow readers apply backpressure. Pi replaces an overflowing backlog with a new `snapshot`, so
  clients must handle a snapshot at any point and replace their state rather than append to it.
- There is no event-ID replay. After a disconnect or restart, reconnect to receive the current
  state.
- An open subscription keeps the object active; WebSocket hibernation is not used.

## Alarms and recovery

A Durable Object has one alarm. [`alarms.ts`](../packages/agents/src/agent/runtime/alarms.ts) stores one due
time per purpose and sets the platform alarm to the earliest actionable deadline. Each purpose also
has a durable in-flight claim with a unique identity and a 60-second retry deadline. Asynchronous
storage transactions commit pending times, claims, and the platform alarm together. Legacy scalar
pending times remain readable. Before handlers run, claiming consumes their old pending times and
persists retry wakes. Acknowledgement removes only the matching claim, preserving a new pending
time written during execution. Clearing a pending time does not cancel a running claim.

Due purposes run sequentially in deadline order, with recovery and scheduled input ahead of
maintenance on ties. A handler failure leaves its retry wake and does not prevent another due
purpose from running; claim/acknowledgement storage failures propagate. This includes recovery
before domain dispatch. Pruning performs one bounded slice per wake, and the memory jobs purpose
starts a coalesced drain without waiting for model completion. Platform alarm retries are a fallback,
not the sole guarantee of another wake:

| Purpose     | Meaning                                                                    |
| ----------- | -------------------------------------------------------------------------- |
| `recovery`  | resume Pi's scheduler after eviction while work is pending                 |
| `schedule`  | reconcile reservations and admit a bounded batch of due inputs             |
| `inbox`     | drain `kodama_event_inbox`, retry transient failures, and prune aged items |
| `outbox`    | flush paced `send_outbox` notifications after the coalesce window expires  |
| `contact`   | retry peer delivery, collect receipts, acknowledge and expire results      |
| `extract`   | hand new entries to the memory agent after 10 minutes idle                 |
| `prune`     | archive and delete old entries when storage is over its threshold          |
| `jobs`      | the memory agent's job runner                                              |
| `artifacts` | collect interrupted uploads, expired artifacts and failed deletes          |

The same file keeps the `recovery` purpose set while Pi has
runnable tasks. The alarm is armed before input is admitted, which covers the window between
admission and Pi's scheduler. Admissions and recovery refreshes run in one serial queue
(`src/lib/serial.ts`), so a refresh never clears an alarm that an admission just armed. When a run
ends in failure Pi leaves queued inputs in its inbox until the next admission, so a refresh that
finds queued submissions but no live task admits a placement write (empty edits, so it changes no
context) whose boundary starts their run instead of stranding them.

On wake, Kodama opens the harness and enables Pi's scheduler. Pi Durable reconstructs pending
tasks and handles their checkpoints, provider retries, and submission deduplication. Its
Cloudflare adapter only supplies SQLite storage; it does not schedule platform alarms or wake
an evicted object. Kodama therefore retains the wakeup alarm, not a second task-recovery engine.
When no task is left, recovery clears only its own time and runs the idle work: waking due
`session_mode: 'new'` schedules or queued inbox events, scheduling extraction and pruning, and any
pending memory refresh. Reopening an idle object preserves an already scheduled extraction deadline,
including one that is due. Admission persists pending extraction activity and clears the previous
idle deadline; when the new work finishes, extraction gets a fresh ten-minute delay. Successful
extraction handoff clears that pending activity and its deadline. Without new input, later recovery
or eviction does not schedule another extraction.

Model calls can be repeated after an interruption. Request IDs prevent duplicate durable inputs,
not duplicate provider billing.

## Event inbox

`AgentService.ingestEvent(agentId, { requestId, source, content, sessionMode?, whenBusy?, metadata? })`
provides a fast-ack ingestion boundary backed by object-local SQLite (`kodama_event_inbox`,
[`src/agent/local-db/inbox.repository.ts`](../packages/agents/src/agent/local-db/inbox.repository.ts),
[`src/agent/inbox.service.ts`](../packages/agents/src/agent/inbox.service.ts)):

- `ingestEvent` persists the event inside `#serial` and arms the `inbox` alarm purpose without
  awaiting Pi admission, D1 revision catch-up, or OAuth refresh. Duplicate `requestId` values return
  the first row's `eventId`; `queued` is true only while that row still waits for dispatch.
- On the `inbox` alarm (or immediately when Pi transitions idle), `dispatchInbox` reads up to 10 due
  rows ordered by `(createdAt, id)`. An existing Pi receipt for a caller's `requestId` settles only
  its matching row. Dispatch coalesces contiguous remaining events sharing both `sessionMode` and
  `source` into one `[Coalesced N queued events]` turn, taking the highest-urgency `whenBusy`
  (`interrupt` > `steer` > `followUp`). Before admission it persists the exact membership and a
  batch request ID outside the public ID namespace, so recovery cannot confuse a caller's receipt
  with the receipt for a new batch. While the inbox row is retained, `sendMessage`, `send`, and
  `submission` reuse the batch receipt for that row’s public request ID. A direct send racing an
  unadmitted reservation fails with `inbox_receipt_unavailable: queued`; retry after dispatch.
- A legacy batch used its first event’s public ID. A withdrawn input with no placed entry proves
  no later member was delivered by that input. For a pruned entry, recovery checks the original
  record in the agent’s archive. If no record proves membership, it logs and marks unconfirmed members `failed` rather than
  reporting success or repeating a potentially completed action. Check the original outcome before
  issuing a new request ID; retrying an ambiguous retained row returns `inbox_receipt_unavailable: failed`.
- When `sessionMode` is `'new'`, dispatch defers the busy batch for five seconds and continues with
  other due events. Once idle, dispatch resets Pi's context window via `root.reset()`, preserving
  older entries in SQLite for extraction and `history_search`.
- When `whenBusy` is `'interrupt'`, dispatch aborts the active Pi turn (`root.abort`) before admitting
  the batch.
- Transient admission errors retry with exponential backoff (base 10s, max 5 attempts); permanent
  refusals settle without infinite loops. Settled rows remain for 7 days for `requestId` deduplication.

## Scheduled tasks

Working agents can opt into `schedule_task`, `list_scheduled_tasks`, `update_scheduled_task`, and
`cancel_scheduled_task` in `settings.tools`. They manage only that agent's reservations. There is no
new public scheduling RPC, external notification channel, or dedicated object. A reservation admits a
normal input at or after its nominal time (`session_mode: 'new'` resets idle context via `root.reset()`
by default for scheduled tasks, deferring briefly if another turn is active so busy chats are never
clobbered; `'resume'` appends via `followUp`); it does not guarantee exact-time execution or wait for
the model in the alarm.

`schedule_task` takes `{ schedule, instruction, session_mode? }`. Supported rules are:

- `{ kind: 'once', run_at: '2027-01-10T09:00:00+09:00' }` or `{ kind: 'once', delay_seconds: 120 }`
  for one execution.
- `{ kind: 'interval', every_seconds: 3600, start_at?, end_at? }` for a fixed elapsed-time cadence.
  The default anchor is creation time plus the period; later times are anchor plus integer multiples,
  never completion time plus the period.
- `{ kind: 'cron', expression: '0 9 * * 0', timezone: 'Asia/Tokyo', start_at?, end_at? }` for Sunday at
  09:00 local time. Cron has exactly five numeric fields supporting `*`, lists, ranges, and steps.
  Day-of-month or day-of-week must be the literal `*`; macros, names, seconds, years, `L`, `W`, and `#`
  are not accepted. The zone must be explicit IANA, not an offset or guessed from the conversation.

Dates require RFC3339 with an explicit offset. Creation requires a future start within 365 days
(`delay_seconds` ranges from 60 to 31,536,000 seconds).
Intervals range from 60 to 31,536,000 seconds. Start is inclusive; end is exclusive and optional.
Cron without an explicit start begins strictly after creation. Invalid calendar dates are rejected;
day 31 skips shorter months. Missing DST wall-clock minutes are skipped, and a repeated minute runs
only at its earlier instant. The numeric cron parser and bounded eight-year calendar search are
implemented in `agent/cron.ts`. Search walks calendar dates and allowed hours/minutes on matching
dates, not elapsed minutes or missed occurrences. Both directions validate the earlier instant by
round-tripping to the requested wall time, which skips DST gaps without silently shifting work.

Datetime parsing and calendar/timezone operations use the Workers `Temporal` global. The agent
Worker and the UI Worker use compatibility date `2026-12-07`, the newest date workerd `1.20261207.1`
supports. A date of `2026-12-01` or later turns the global on, so neither Worker sets the `temporal`
flag. The agent Worker still sets `global_fetch_strictly_public`, which has no enable date. The types
for the methods this code calls live in `lib/temporal.ts`.
No cron parser dependency, Luxon, handwritten timezone tables, or system-timezone inference is used.

The pure rules live in `agent/schedule-spec.ts`, orchestration in `agent/scheduling.service.ts`, queries in
`agent/local-db/scheduled-tasks.repository.ts`, and model adapters in `tools/scheduled-tasks.ts`. Definitions store
next-time/cursor progress, `category` (`schedule` or autonomous `followup`), `followupHop`,
`sessionMode`, and mutable status (`active` / `paused`) alongside uniquely addressed occurrence
receipts. No future occurrence queue is pre-generated. At most 100 active or paused/unsettled
reservations are allowed; instructions are limited to 16,000 characters, listings to 50 per stable-ID
page, and dispatch to 10 attempts per pass. Listings accept a definition-state filter and cursor.

After downtime, only the latest due nominal occurrence is materialized, recording the coalesced
range. A definition has at most one unfinished occurrence, including Pi's pending/running input.
Long executions therefore do not overlap themselves. Completion callbacks, recovery, and a
60-second receipt fallback unblock the next occurrence without spinning on a past deadline.

New occurrences use `scheduled:<task UUID>:<nominal epoch milliseconds>` as their private Pi key;
public messages cannot claim this key. Recovery of an unfinished legacy occurrence checks its queued
or placed input for the scheduled task ID and nominal time before accepting a receipt under the old
public key. Unadmitted work and unrelated receipts use the new key; an unverifiable receipt fails
visibly rather than being replayed or reported as a successful run. Claiming atomically
inserts that occurrence and advances its definition cursor; a persistent alarm claim already covers
the handoff. When a `session_mode: 'new'` occurrence sees an active Pi run, `deferOccurrence` postpones
its wake by 5 seconds without consuming retry `attempts`. Retries reconcile Pi acceptance before
rechecking current admission policy. An `admissionStarted` marker is persisted before crossing that
boundary, so a later refusal or retry limit cannot turn uncertain acceptance into terminal failure.
Confirmed pre-admission transient failures retry with exponential backoff (60 seconds to one hour),
stopping after five attempts; permanent refusal stops immediately. Uncertain admission retries without
that terminal cutoff. Current lifecycle, tool policy, credentials, and storage checks still apply.
Accepted model failure settles that occurrence, not the recurring definition; so do exhausted
pre-admission retries and refusals while the agent is paused or archived. Only a refusal that
applies to the definition itself (tool disabled, agent removed, credential revoked) ends it. `submitted` means
accepted, not successful.

Creation replays use the durable tool-task identity and canonical arguments before revalidating dates
or generating a default anchor. `update_scheduled_task` supports pausing, resuming, rescheduling, and
editing `instruction` / `schedule` / `session_mode` within the authority below (recomputing `nextDue` and
rearming the alarm). Cancellation stops future materialization, reports any already
claimed execution as too late to cancel, and never calls global conversation cancellation. Global
conversation cancellation likewise does not remove future reservations. Terminal receipts are saved
before pruning; pruning defers while admission may have started or an accepted submission remains
unresolved. Never-admitted claims do not block pruning, so storage-pressure retries can recover.
Settled receipt details may be removed after 30 days, while definitions and cursors are retained as
replay tombstones. Request IDs prevent duplicate input admission, not repeated model calls or provider
billing after interruption.

An **owner-only current run** may create, update, or cancel any reservation. A **scheduled-only
run** (all adopted inputs are `kodama.scheduled-message`) may create a one-time follow-up (`kind:
'once'`, defaulting to `session_mode: 'resume'`) and update or cancel follow-ups, but cannot change
ordinary schedules or create recurring jobs. Creating or rescheduling a follow-up from such a run
advances its depth, up to `MAX_FOLLOWUP_HOPS = 5`. Peer, mixed, idle, and unresolved runs cannot
mutate reservations. Authority is checked against the running tool and exact adopted input set at
the mutation boundary; prior peer history and web reads do not revoke owner-only authority. Listing
is read-only and available to other runs when enabled.
Opt-in grants bounded model discretion, not proof of the owner's approval of every argument; prompt
injection and recurring-cost risks remain.

Scheduled inputs use `kodama.scheduled-message`, never owner provenance. They do not grant URLs from
the instruction; existing known URLs and normal search remain usable, with no restored contact-taint
ban or one-shot web permission. They start their own contact hop at zero and retain the three-hop
peer limit. Scheduled-only model usage is attributed to the system; an adopted mixed run charges the
working agent once, with owner attribution taking precedence over peer and then system attribution.
Dedicated memory jobs retain their requester/job accounting.

Scheduled runs are **silent by default**: normal `done` completions record their occurrence receipt
without inserting a user-facing inbox notification. Model failures, cancellations, and pre-admission
refusals still emit a bounded `schedule` inbox notification atomically with the receipt, while
proactive findings and alerts go through `send_outbox` (see [extensions.md — Outbox](extensions.md#outbox)).
Inbox reads use descending sequence pagination and exact acknowledgements; see
[extensions.md — Inbox API and retention](extensions.md#inbox-api-and-retention).

Exceptions and business calendars, sub-minute recurring cadence, full RRULE, external notification
delivery, and UI management are outside this version.

## Storage in the Durable Object

Each object's SQLite holds two sets of tables:

- **Pi Durable's tables**: entries, tasks, documents, submissions, and their metadata. Pi creates
  and migrates them. Pruning reads and deletes old rows using Reylo `.sql` queries checked against
  [`sql/pi-tables.sql`](../packages/agents/sql/pi-tables.sql), which must be checked on every Pi
  upgrade.
- **Kodama's tables**, prefixed `kodama_`, defined in
  [`sql/durable-object/migrations/`](../packages/agents/sql/durable-object/migrations/): model
  invocation usage (`kodama_usage`), the memory agent's job queue (`kodama_memory_jobs`), the
  `remember` count per turn (`kodama_remember_turns`), the always-loaded memory copy
  (`kodama_always_loaded`), pruning runs (`kodama_prune_runs`), legacy contact metadata
  (`kodama_external_data`), the known URLs checked on every fetch (`kodama_known_urls`), scheduled
  definitions/occurrences (`kodama_scheduled_tasks`, `kodama_scheduled_occurrences`), event inbox
  rows (`kodama_event_inbox`), deferred tool call approvals (`kodama_deferred_calls`), artifacts,
  contacts, and notifications. Their SQL migrations are applied synchronously by
  `src/agent/local-db/local.ts` before the harness opens.

Small values use the object's key-value storage under `kodama:` keys: alarm times, prune limits,
shared spaces, the applied configuration (`kodama:config-version`, `kodama:applied-settings`,
`kodama:agent-id`), a held version (`kodama:pending-config`), and the state copy (`kodama:status`).

## Development

The local SQLite baseline (`packages/agents/sql/durable-object/migrations/0000_init.sql`) defines
`kodama_external_data` and `kodama_known_urls` for permanent external contact and durable URL
provenance (see [Public web tools](#public-web-tools)). Web
rate limits/cooldowns are held in memory and tool execution logs rely on Pi Durable's own
`entries` table rather than extending `kodama_usage` or management D1. Existing development state is disposable; start
with fresh local state when resetting local databases. Current-runtime persistence, durable URL
provenance checked on every fetch, and interruption recovery remain required.

Install the toolchain pinned in `mise.toml` (Node.js and pnpm 12.14.0) with mise, then install
dependencies and run scripts through `pnpm` (`vite-plus` is managed solely as a workspace
dependency in `pnpm-workspace.yaml`):

```sh
mise install
pnpm install
cp packages/agents/.dev.vars.example packages/agents/.dev.vars
# Set only CREDENTIAL_KEK_V1 to base64 of 32 random bytes; keep it across restarts.
# Never store provider API keys in .dev.vars; register them through the CLI below.
pnpm dev:agents
```

`pnpm dev:agents` first prepares Reylo SQL types and applies both D1 databases' SQL migrations
locally, then runs `vp dev`, which starts the Worker through the Cloudflare Vite plugin (it reads
`cloudflare.config.ts` in the `development` mode) with local D1, R2, and Durable Objects. It does
not use `cf dev`: the workspace provides Vite only as Vite+ (`vp`), so `cf dev`, which delegates to
a `vite` binary, would fetch an unrelated Vite with npx and fail. It exposes RPC, not a browser page. `cli/migrate.ts` uses Vite's `.wrangler/state/v3`
persistence root and the binding names as local D1 IDs. It requires no Cloudflare account or remote
database ID; `cf d1 list --local` uses a different local resource catalog and is not needed.
Repeated starts preserve existing data, and migration failure prevents the Worker from starting.
Stop the dev server before restarting it so only one process is using its local storage. To
discard disposable local D1, R2, and Durable Object state (including pre-Reylo dev databases), stop
the dev server, run `rm -rf packages/agents/.wrangler`, and restart `pnpm dev:agents` (then re-register
credentials and re-run `pnpm agent seed`).

| Command                                  | Effect                                                                  |
| ---------------------------------------- | ----------------------------------------------------------------------- |
| `pnpm check`                             | `tsrs` type check, type-aware Oxlint, Oxfmt check, and tests            |
| `pnpm typecheck`                         | type check with `tsrs`, the Rust port of the TypeScript compiler        |
| `pnpm typecheck:compat`                  | compatibility type check with TypeScript's `tsc` (used in CI)           |
| `pnpm test`                              | workspace tests                                                         |
| `pnpm format`                            | format the repository                                                   |
| `pnpm build` (in `packages/agents`)      | `cf build` into `.cloudflare/output/v0/`, no deploy                     |
| `pnpm cf:types` (in `packages/agents`)   | regenerate runtime types                                                |
| `pnpm db:prepare` (in `packages/agents`) | rebuild Reylo `.reylo/typecheck.sqlite` and `.reylo/types/` from `sql/` |

### Local agent CLI

With `pnpm dev:agents` running, send messages from another terminal at the repository root:

```sh
# Read an explicitly exported environment variable; never pass the key itself as an argument.
pnpm agent credentials add --provider openai --key-from-env OPENAI_API_KEY
# Or read the key from a protected file on stdin:
pnpm agent credentials add --provider openai < /secure/path/openai-key
pnpm agent credentials list
# Alternatively, run credentials login --provider openai before seed.
pnpm agent seed
pnpm agent create second --name "Second agent"
pnpm agent list
pnpm agent send assistant "Hello!"
pnpm agent send second "Hello from the second agent!"
pnpm agent snapshot second
# Sign in with ChatGPT instead; this replaces the openai API key for every agent on openai.
pnpm agent credentials login --provider openai
pnpm agent send assistant "Continue the conversation."
pnpm agent snapshot assistant
pnpm agent notifications assistant --unread --limit 20
pnpm agent notifications assistant --before 42
pnpm agent notification-read assistant 41
pnpm agent cancel assistant
pnpm agent pause second
pnpm agent resume second
pnpm agent archive second
pnpm agent restore second
pnpm agent delete second
# Set agentId to the full UUID from pnpm agent list.
pnpm agent send "$agentId" "Hello!" --request-id my-test-1
pnpm agent send assistant "Change direction." --steer
pnpm agent send assistant "Hello!" --events
pnpm agent --help
```

The CLI works like this:

- `<agent>` is a UUID, a slug, or a unique UUID prefix. `seed` creates the first agent, slug
  `assistant`. `create` uses current server defaults; its display name defaults to its slug.
  Each provider has one credential, which every agent on that provider uses; a fresh agent's
  provider must have one. Repeated seed preserves existing agents.
  `list` includes every registered working and dedicated agent, with its UUID, optional slug,
  display name, status, and desired/applied configuration versions. Results are JSON.
- Credential registration is write-only. Listing returns only metadata (ID, kind, provider, status,
  fingerprint, last4 and timestamps), never key or token values. Adding a key or logging in for a
  provider replaces its previous credential; revoke immediately prevents further resolution. Configure
  `CREDENTIAL_KEK_V1` in the local Worker before registration; the CLI never manages Worker Secrets.
  `.dev.vars` must contain only the KEK and non-secret local settings, never provider API keys.
  The CLI does not load credentials from `.dev.vars`: supply a temporary key variable in your
  shell or pipe a key from a protected source, then register it into the encrypted local store. Never paste keys into command-line arguments or shell history.
- `credentials login --provider openai` calls Pi `Models.login` on Node with an in-memory store,
  a lazily initialized installation ID and agent name `kodama`. It prints the authorization URL, then accepts
  the final redirect URL without echoing it. The browser callback uses `127.0.0.1:1455`; if that port
  is occupied, cancel the other login first. A remote browser can paste the full redirect URL back
  into the CLI. Login validates the issued client ID and `chatgpt.tokens.use.direct` scope, then
  registers an `oauth_subscription` through the same write-only endpoint. No `auth.json` is written.
  Login never seeds agents; it replaces the openai credential, which existing agents on openai use
  from their next model call. Registration itself also lazily initializes identity, without
  creating agents. Browser completion requires the owner; automated tests
  exercise Pi's real authorization/manual-redirect flow with a mocked token endpoint.
- `dev seed-credentials < /secure/path/provider-keys.json` remains a bootstrap shortcut: the JSON
  maps provider IDs to keys, which are encrypted into local D1, each replacing its provider's
  credential unless the provider already uses that key, before seeding. Keep input files outside the repository with mode 0600.
- The same agent keeps its conversation in local Durable Object storage.
- `send` prints assistant text as it arrives, prints request IDs on stderr, and exits nonzero on a
  model failure or an interrupted stream. `--events` prints the JSON events instead. To retry
  safely, use a full agent UUID and `--request-id` from the first attempt, then repeat the
  command unchanged. Request IDs are per agent; a slug can be reassigned.
- `notifications` returns newest-first JSON pages, with an exclusive `nextBefore` cursor for
  `--before`. `--unread` filters agent-wide unread metadata; `--limit` is 1–100 (default 50).
  `notification-read <agent> <seq>` acknowledges exactly one sequence, idempotently, without
  deleting the result. It returns `{ found: false }` for missing or expired metadata.
- Ctrl+C disconnects the CLI without stopping the agent; `cancel` stops it.
- `pause`, `resume`, `archive`, `restore`, and `delete` move an agent through its
  [lifecycle](#lifecycle) and print its registry row.
- `artifacts upload/list/download/delete` operates on an admitted working agent's arbitrary binary
  files. Downloads require a new local path, use private file permissions, and never print file bytes
  to the terminal or overwrite an existing file. See [Artifact operations](extensions.md#artifact-operations)
  for upload, tool configuration, code execution, and download examples.

The CLI ([`cli/`](../packages/agents/cli/)) connects to a token-authenticated adapter at
`127.0.0.1:5173`, which calls the Durable Object RPC methods. Only the `development` mode selects
the adapter. Its token is generated into the ignored `.cloudflare/cli-token`; restart the dev
server if another configuration evaluation replaces it.

`cf build` and `cf deploy` use the private production entrypoint. Never deploy with
`--mode development`.

## Testing

Tests use Vitest with the Cloudflare plugin, so they run inside workerd with real RPC, Pi Durable,
SQLite, D1, R2, eviction, and alarms. Only the external model request is mocked, and no API key is
needed. `vitest.worker.config.ts` reads the SQL migrations of both D1 databases and Durable Object
local storage, computing expected column snapshots in SQLite so tests fail when migrated schemas
differ. `vitest.config.ts` runs this project alongside a Node project for portable unit tests and
the native CLI tests (the list is in `vitest.node.config.ts`; see [testing.md](testing.md)). Both projects run with `pnpm check` and share the Istanbul
coverage report from `pnpm test:coverage`. The entrypoint tests mock token access and HTTP transport,
not argument parsing or stream output; the token tests use temporary directories and remove them.

Tests sit next to the module they test, as `<module>.test.ts` in the same folder. Shared helpers
are in `src/testing/`, which production code never imports, and `vitest.setup.ts` applies the D1
migrations before the tests.

Check a Durable Object method that rejects inside the object with `rejectionInObject`
(`src/testing/rpc.ts`): under the Vitest plugin, an RPC to an object that rejects leaves it with an
active reference, and a later `evictDurableObject` on it times out. Public RPC rejection tests are
retained, but currently emit unhandled-rejection and request-cancellation diagnostics under the
plugin; see [workers-sdk #14736](https://github.com/cloudflare/workers-sdk/issues/14736). These
logs are not suppressed, and a passing assertion does not mean this runtime issue is resolved.
The current risk assessment permits these known diagnostics: a deliberately incorrect rejection
assertion still fails the suite with exit code 1, and the local dev Worker rejects an unknown-agent
management RPC without these diagnostics and continues serving snapshot, cancel, and seed calls.
This is evidence for the tested paths, not a guarantee about every RPC failure. Do not generalize
this allowance to new errors or timeouts; keep rejection assertions and the object-eviction tests.

| Path                                                 | Contents                                                      |
| ---------------------------------------------------- | ------------------------------------------------------------- |
| `src/testing/model.ts`                               | mocked OpenAI Responses streams: text, tool calls, inspection |
| `src/testing/rpc.ts`                                 | a scripted model, `waitForAnswer`, SSE readers, rejections    |
| `src/testing/conversation.ts`                        | a long conversation that compacts, for pruning tests          |
| `src/testing/memory.ts`                              | the memory database, records, and the memory agent            |
| `src/testing/management.ts`                          | the seed, the owner, registry rows, and configuration changes |
| `src/control-plane/workflows/agents.service.test.ts` | creation, renames, listing, versions, conflicts, rollback     |
| `src/control-plane/workflows/seed.service.test.ts`   | the seed, the first agent, the memory agent's versions        |
| `src/control-plane/registry.service.test.ts`         | admission without object storage, and resolving references    |
| `src/control-plane/audit.service.test.ts`            | audit provenance, pagination, and metadata filtering          |
| `src/control-plane/db.test.ts`                       | D1 behavior and migrated management schema parity             |
| `src/agent/local-db/local.test.ts`                   | Durable Object local SQLite migration parity                  |
| `src/agent/runtime/config-apply.test.ts`             | applying at idle, convergence, partial failures, restrictions |
| `src/index.test.ts`                                  | the entrypoint's HTTP refusal and the daily cron              |
| `src/agent/agent.test.ts`                            | the Agent RPC and input validation                            |
| `src/agent/runtime/events.test.ts`                   | `send` and `subscribe` streams                                |
| `src/agent/runtime/alarms.test.ts`                   | alarm purposes; failures, cancellation, and recovery          |
| `src/control-plane/config.test.ts`                   | the settings schema, and versions applied across eviction     |
| `src/control-plane/models.test.ts`                   | provider credentials                                          |
| `cli/*.test.ts`                                      | the CLI's commands, token, stream output, and adapter Worker  |

The memory tests are listed in [memory.md](memory.md#testing). Name every test file
`<module>.test.ts` after the module it tests, in the same folder; describe the observable behavior it checks, and run `pnpm check` before submitting.

## Deployment

From `packages/agents`:

1. Log in with `pnpm cf auth login`.
2. Create the D1 databases `kodama-memory` and `kodama-management` and the R2 bucket
   `kodama-archive` that `cloudflare.config.ts` binds.
3. Find the database IDs with `pnpm cf d1 list`; the pinned CLI requires IDs, not database or
   binding names. Apply the migrations with
   `pnpm cf d1 migrations apply <memory-database-id> --dir sql/memory/migrations` and
   `pnpm cf d1 migrations apply <management-database-id> --dir sql/management/migrations`, then
   check that `pnpm cf d1 query <management-database-id> --sql "PRAGMA foreign_keys"` returns 1.
4. For the **first deploy**, prepare a private `.env` file outside the repository with just one
   entry: `CREDENTIAL_KEK_V1=<base64-encoded random 32-byte key>`. Do not include provider keys.
   Create the Worker and provision the required secret together with
   `pnpm run deploy --secrets-file /secure/path/agents-secrets.env`. A Worker that does not yet
   exist cannot receive the secret in advance.
5. On subsequent deploys, run `pnpm run deploy` to inherit the existing secret. For an existing
   Worker, `pnpm cf workers secrets update --help` describes the separate secret update command.
   Do not rotate the KEK: changing it makes stored credentials unreadable (see [credentials.md](credentials.md)).
6. Through the trusted RPC boundary, register an active credential with `putCredential` for each
   configured default/memory provider, then call `AgentService.seed()`; it is idempotent.
   No owner role is required;
   the local registration adapter is not deployed.

The Worker exports one Durable Object class, `Agent`, with SQLite storage, bound as `AGENTS`; the
memory agent is an object of it (see [Dedicated agents](#dedicated-agents)). It also exports the
single default entrypoint `AgentService` for conversation and management RPC. Its cron trigger (`17 3 * * *`, UTC)
reconciles configuration versions, ingests usage, purges deleted agents past their grace period, forgets expired subscription logins, checks consistency, recovers MCP authorizations and registrations, then runs the memory consolidation (`AgentService.scheduled` in `src/index.ts`). `workersDev` is disabled.
The agents package uses `cf`, `cloudflare.config.ts`, and the Cloudflare Vite plugin; Wrangler is only
a transitive dependency there.

### Production updates

Cloudflare Workers Builds watches `main` for both Workers, with previews disabled. Each push
starts two independent builds without waiting for GitHub Actions. Check CI before merging and keep
RPC changes compatible with the previous deployment of either Worker.

Both builds run `pnpm install --frozen-lockfile` from the repository root. The remaining commands
and build variables live in each Worker's **Settings → Builds**:

- `kodama-agents`: run `db:prepare` and `pnpm exec vp build` in `packages/agents`, then apply
  management and memory migrations with `MANAGEMENT_DB_ID` and `MEMORY_DB_ID` before
  `pnpm exec cf deploy --prebuilt`. The Worker inherits its KEK; do not add it to Builds.
- `kodama-ui`: run `pnpm run build` in `packages/ui`, then pass the custom domain and both
  `ACCESS_TEAM_DOMAIN` and `ACCESS_AUD` to `wrangler deploy` via `--domain` and `--var`.
  The empty values in `wrangler.jsonc` are for local development, not production.

## Usage and audit reads

The same `AgentService` exposes `usage(query)` for daily per-agent/per-credential catalog
amounts and `audit(query)` for descending, cursor-paged management events. Both use the same private binding as configuration RPC.
Credential summaries include effective expiry, daily-ingested last use, committed refresh time and
safe refresh failure health, without decrypting secrets during reads. See [usage.md](usage.md) for
attribution, aggregation and completeness, and [credentials.md](credentials.md#usage-audit-and-credential-health)
for audit pagination, event semantics and health fields. Management audit and daily totals remain
in D1 indefinitely; acknowledged local usage detail expires after 30 days. No audit R2 export runs.

## Consistency check

The daily cron runs a bounded, resumable consistency check after the purge
([`src/control-plane/workflows/consistency.service.ts`](../packages/agents/src/control-plane/workflows/consistency.service.ts)).
It finds what slipped past the immediate paths (credential replacement and revocation, pause, and
delete take effect at once and are not replaced by it), fixes only what repeats a commitment, and
reports the rest:

| Check               | Anomaly                                                                   | Action  |
| ------------------- | ------------------------------------------------------------------------- | ------- |
| `credential_status` | an agent's model provider credential is `needs_reauth`                    | report  |
| `coverage`          | an agent's model provider, the memory agent's included, has no credential | report  |
| `stuck_purge`       | a purge not finished 24 hours after its grace period ended                | resume  |
| `orphan_memory`     | memory D1 data of an agent the registry lacks or has `deleted`            | report  |
| `version_drift`     | a desired version written over an hour ago and not applied                | re-push |

- **Bounded and resumable**: each check reads at most 500 rows per run after its own cursor in
  `consistency_cursors`, and commits the cursor before the next check starts. A run moves a cursor
  only from the one it read, so a manual run overlapping the cron never moves another check's
  progress back. A run over more rows continues in the next run; a check that fails is recorded
  and resumes from its last committed cursor, and the other checks still run. `orphan_memory`
  walks the memory tables' indexes one agent ID at a time, so a page costs at most a few index
  seeks per ID however much memory one agent has.
- **One purge at a time**: every purge run, the cron's or a stuck-purge resume, holds the agent's
  purge lease (`purge_lease_id`, `purge_lease_until`, 15 minutes) while it runs and renews it
  before each step; a second run finds it held and reports it. A run that stalled past its lease
  finds it taken over at its next step and stops. Each step's batch, with its deletions and audit
  row, and the tombstone's batch, with the removal of the usage checkpoint, open with a fence that
  fails the whole batch unless the run still holds the lease at that step, so a stale run commits
  none of its management D1 changes: step progress, audit rows, the tombstone, or the removal of
  the usage checkpoint. The memory D1 rows and R2 objects a memory or archive step deletes go
  before that batch, so a stale run may still delete some of them; those deletions only repeat what
  the run that took over deletes anyway. A run that lost its lease reads the agent again: when the
  run that took over has finished the purge, it reports the agent `deleted` with no purge held.
  Usage ingestion creates no checkpoint for a `deleted` agent, so a
  page read before the purge finished and committed after it adds nothing. Within a fixing check, an agent whose fix
  throws is reported (`action: 'reported'`) and the rest of the page still runs.
- **Honest actions**: a finding says `resumed` or `repushed` only when the purge made progress
  or the object applied a newer version; otherwise it is `reported` with what happened. A purge
  step that used up its run's bounds made progress and is `resumed`; one held back is `reported`
  with why: another purge run in progress, an object that has not confirmed its stop, an
  unfinished invocation, or a memory job still running about the agent.
- **Unreadable stored state**: a stored report that does not parse is ignored, and the run stores a
  fresh one.
- **Mid-change agents**: agents in `provisioning`, `pausing`, or `deleting` are never reported or
  re-pushed by `credential_status`, `coverage`, `version_drift`, or `orphan_memory`; the purge
  removes a deleting agent's data. `orphan_memory` finds an agent by any row that belongs to it
  alone: its scope's records and scope revision, skills, task progress, extraction checkpoint,
  archive segments, the revision claims of its checkpoint, skills, and tasks, and the history of its
  skills and tasks; shared records it wrote, and their history, belong to their space. Archive segments are read from their
  D1 rows, which belong to a registered agent while pruning writes them. Nothing in memory D1 or R2
  is deleted by this check.
- **Report**: every run is audited as `consistency.check` (target `system:consistency`, source
  `operator` for a manual run and `system` for the cron) with its
  counts, whether it was complete, and the checks that failed, and is stored as the latest report,
  read with `AgentService.consistencyReport()` (counts, failures, and the first 100 findings). The
  admin UI shows it. `checkConsistency()` runs a check at once; the CLI has
  `pnpm agent consistency [check]`.

## Connecting a UI

`packages/ui` is the UI Worker (`kodama-ui`, `packages/ui/wrangler.jsonc`). Its service binding
`AGENT_SERVICE` points at `kodama-agents`, and it binds no D1 and no secret. Server code reads the
binding from `cloudflare:workers` (the adapter's platform proxy in `vite dev`), typed by the
`AgentServiceRpc` interface in `packages/ui/src/shared/api/agent-service.ts`, which mirrors the RPC
contract with `import type` from `@kodama/agents/protocol` only.

- **Authentication**: `hooks.server.ts` verifies the Cloudflare Access JWT of every request
  (`Cf-Access-Jwt-Assertion` or the `CF_Authorization` cookie) with `jose`: its RS256 signature
  against the team's certs, the issuer `https://<ACCESS_TEAM_DOMAIN>`, the audience `ACCESS_AUD`,
  and its lifetime. Missing settings refuse every request except in `vite dev`. The installation has one
  operator, so whoever Access admits operates it.
- **Reads and commands** are SvelteKit remote functions (`pages/workspace/api/workspace.remote.ts`):
  the registry with unread counts, an agent's configuration, reservations, notifications,
  memories, and deferred calls, `catalog()`, `sendMessage`, `cancel`, `resolveDeferredCall`, and a
  model-and-tools edit written with `updateConfig` on top of the version it was made from. Edits
  save one at a time per agent. A newer draft survives a failed write. An external version change pauses autosave until the operator reloads the settings or reapplies the draft on that version. The browser issues a new
  `requestId` for every message it sends. A send that fails is listed above the input, where
  再送 sends it again under its own ID and 破棄 drops it; typing the text again sends a new message.
  A message waits for the settings edits made before it, and is not sent while a save failed or
  the agent has not applied a saved version (`apply.state: 'failed'`); the registry is read again
  to see when it has. The input's sheet shows why an agent takes no messages, also over a draft.
- **Settings**: a modal over the workspace, opened by the sidebar's settings button and kept in
  the URL fragment (`#settings/<section>`, `#settings/agents/<uuid>`), so Back closes it and a
  link opens it in place. Its sections call the management methods above, the credential methods,
  `usage`, `audit`, and the consistency report through their own remote functions
  (`pages/settings/api/settings.remote.ts`). It has no form to create agents; see
  [Creating agents from chat](#creating-agents-from-chat). Their results are typed in the protocol
  (`CredentialMetadata`, `CredentialCoverage`, `UsageReport`, `AuditPage`), so the UI reads them
  without importing agents code. An agent's configuration history reads older pages of 50, each
  from the oldest version of the page above it as it reads now, so a version saved meanwhile
  leaves no gap, and none past version 1. Credentials are listed one per provider; revoking one
  first shows the agents whose model uses its provider. With no working agent, the workspace offers
  to create the first one (`seed`) once any provider has an active credential. `seedProviders()`
  names the preferred defaults; a missing one is filled from another connected provider, and with
  none connected the empty state does not require OpenAI. The workspace's settings pane shows an
  agent's model and tools only once they were read for that agent, so after the selected agent is
  deleted its successor never shows the deleted one's, and a failed read is retried only while
  its agent is shown.
- **Events**: `GET /api/events` opens `subscribe()` for every readable working agent and merges them
  into one SSE stream of `agent` events, `{"agentId": …, "event": <AgentEvent>}`. When any upstream
  ends the merged stream closes, `EventSource` reconnects, and every agent starts again from a fresh
  `snapshot`. Chat uses `sendMessage` rather than `send`, since the open subscription already
  carries the run's events.

## Security

- The agent Worker has no public HTTP interface. Only server Workers call its service-binding RPC.
  A UI Worker must authenticate the operator before forwarding requests.
- Only the agents Worker binds D1. The UI Worker never binds a D1 database; it reaches the
  registry and configuration through the private `AgentService` binding.
- `AgentService` admits only registered working agents, so an unknown or mistyped ID never creates
  an object.
- Provider credentials are encrypted D1 rows, outside settings and RPC results. Only
  `CREDENTIAL_KEK_V1` is a Worker secret. Never commit `.dev.vars`, credentials or generated local
  state.
- Outputs and stored content are not redacted: credentials are supplied only for provider
  authentication, not model context or result fields. Provider output streams without a redaction
  buffer. Do not paste secrets into ordinary content. Credential background logs contain categories,
  not raw exception objects (see [credentials.md](credentials.md#leak-prevention-boundaries)).
- Untrusted RPC input is validated with valibot at the boundary.
- A shared space accepts only records that two agents
  keep (see [memory.md](memory.md#shared-memory)).

## References

- [Pi Durable on Cloudflare](https://earendil.com/posts/pi-durable-on-cloudflare/)
- [Pi Durable spec](https://github.com/earendil-works/pi/blob/main/packages/durable/docs/spec.md)
- [Cloudflare cf CLI](https://blog.cloudflare.com/cloudflare-cf-cli-launch/)
- [Cloudflare RPC](https://developers.cloudflare.com/workers/runtime-apis/rpc/)
- [Durable Objects SQLite storage](https://developers.cloudflare.com/durable-objects/api/sqlite-storage-api/)
