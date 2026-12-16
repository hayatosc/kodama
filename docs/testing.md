# Test execution

This document covers the tests of `packages/agents`; paths are relative to that package.

`pnpm check` still runs every test, in addition to TypeScript, type-aware lint and formatting.
The Vitest projects use different runtimes rather than different levels of coverage:

- `vitest.node.config.ts` lists portable unit tests and native CLI tests. They do not load
  Worker bindings or apply D1 migrations. The same list excludes these files from workerd,
  so a test file runs in exactly one project. Node files remain sequential because native
  OAuth callback tests use the fixed loopback port 1455.
- `vitest.worker.config.ts` runs the remaining tests with real Workers bindings. D1
  migrations, object SQLite, R2, alarms, eviction and RPC remain enabled. Files share one
  runtime per Vitest worker; see Shared workerd runtime.
  Unlisted test files default to this project; review their runtime dependencies before
  adding them to the portable list. `src/lib/*.test.ts` covers the portable helper layer.

## Which runtime a test needs

| Test concern                                                           | Runtime | Reason                                                                       |
| ---------------------------------------------------------------------- | ------- | ---------------------------------------------------------------------------- |
| CLI command/request conversion and stream parsing                      | Node    | Standard JavaScript, Fetch, streams and FormData                             |
| Native CLI and OAuth callback listener                                 | Node    | Local filesystem, processes or actual loopback HTTP                          |
| Cron and calendar schedule                                             | workerd | Native `Temporal`; compatibility date 2026-12-07 turns the global on         |
| Interval schedule arithmetic                                           | Node    | BigInt step walk; importing the module does not call `Temporal`              |
| Envelope crypto, refresh HTTP, validation and pure helpers             | Node    | Standard Web Crypto, mocked Fetch and pure functions                         |
| Memory evidence construction and skill validation                      | Node    | No storage access; storage imports are type-only                             |
| Search/provider HTTP fixtures, URL and search-result normalization     | Node    | Standard Fetch with mocked external services                                 |
| Agent, control-plane, credential-vault and memory workflows            | workerd | Real D1, object SQLite, R2 or Durable Object behavior                        |
| Schema/migration comparisons                                           | workerd | Execute the generated migrations against the real storage adapters           |
| Provider registration regression in `src/control-plane/models.test.ts` | workerd | Explicitly checks statically bundled OAuth registration in Workers           |
| HTML extraction and fetch                                              | workerd | Cloudflare HTMLRewriter; do not replace it with a Node DOM implementation    |
| Code execution                                                         | workerd | Real Dynamic Workers, compilation and binding/network isolation              |
| Mixed pure/storage test files                                          | workerd | Preserve their integration cases rather than weakening them to move the file |

The Workers filesystem cannot read Vitest's host-side transformed-module cache. Keep
`fsModuleCache: false` for workerd: enabling it fails before collection with a missing
`node_modules/.vitest-cache/...` file. Prebundling dependencies was also tested but did not
improve the measured representative run, so it is not enabled.

MCP transport/OAuth HTTP fixtures and definition/registration parsing also run in Node;
credential persistence, assignment, recovery and invocation remain in workerd.

## MCP recovery fixture

The 101-request OAuth recovery regression crosses the recovery batch limit of 100. It runs two
real recovery passes with D1 requests, completed transactions, credential and expiry checks, and
catalog publication. It verifies all 101 discovered requests and their notice IDs, with no code
exchange or assignment. Only the completion-notice RPC is mocked to avoid launching model runs;
adjacent single-request tests exercise durable notice delivery. The batch test has a 30-second timeout.

## CI sharding

On a GitHub-hosted runner the whole `pnpm check` took about 7 minutes, of which the tests took
386 seconds. The test bodies take about 173 seconds in total; the rest is per-file setup in the
workerd project. With isolation, every test file starts its own Miniflare runtime, and the main
Vitest process serializes and sends the file's whole module graph to it (`transform` is about
70% of the reported duration). A CPU profile of the main process showed about 5 seconds of
serialization per workerd file, and the workerd processes compile those modules again per file.

That cost is bound by the runner's CPU, not by Vitest's worker count. Locally (4 cores), the
full suite took 497 s in one process and 341 s as two concurrent `--shard` processes on the same
machine. CI therefore runs the tests as four `--shard` jobs on separate runners, beside one job
for TypeScript, lint, formatting and the build. The `Check and build` job passes only when all of
them pass, so it remains the single status to require. The test list and timeouts are unchanged.
Locally, `pnpm check` still runs everything in one process.

## Shared workerd runtime

The workerd project sets `isolate: false`, so each Vitest worker keeps one Miniflare runtime and
module graph across files instead of rebuilding them per file. Locally this took the workerd
project from 497 s to about 100 s. The project caps `maxWorkers` at 4: each worker holds a full
runtime and module graph, and using every core can exhaust memory on a developer machine and take
the test process down. Four workers leave half of an eight-core machine for the host; raise the cap
only after measuring memory on the target machine.

Before every file, `vitest.setup.ts` removes what the previous file left that this one can see:

- every row of both D1 schemas, first, so an alarm a previous file's working agent left behind
  finds no registry row or credential and makes no model call against this file's mocked fetch;
- every object in the archive bucket;
- the memory agent's storage, alarm and instance: it is the one object every file addresses by
  the same name, and its job drain lives in memory. Working agents need nothing, because tests
  address them by fresh UUIDs;
- the cached seed in `src/testing/management.ts`.

After each file it restores mocks, global stubs and real timers.

It also imports `@earendil-works/pi-ai/api/openai-responses`. pi-ai otherwise loads the model API
on the first model request, and under the module runner that import is a Vite fetch from the host.
On a loaded host it took about 9 to 11 seconds, inside the first test's 10-second answer wait, so
the first model-driven test of a file timed out and its still-running turn then consumed the next
test's fetch mock. Do not repeat the import in test files.

`reset()` from `cloudflare:test` is not used, because it leaves SQLite-backed object storage and
D1 intact. `abortAllDurableObjects()` is not used either: alarms of objects created after it
stopped firing.

Module-level code runs once per Vitest worker, not once per file. A helper must not register
hooks when it is imported (`beforeAll(seedOnce)` at the top of `src/testing/memory.ts` seeded
only the first file that imported it); call such hooks from each test file instead. Keep
module-level state in tests and helpers resettable from `vitest.setup.ts`, as `forgetSeed()` is.

A test whose agent keeps working after it ends (a turn retried in the background, for example)
can reach the next test's fetch mock, which shows up more often with the faster shared runtime.
Stop such agents in `afterEach` with `stopAgentObject` from `src/testing/rpc.ts`, as
`src/mcp/registration/chat.service.test.ts` does. A test that passes alone but fails in the full run
usually depends on state another test or file left behind.

## End-to-end scenarios

Browser end-to-end tests live in `packages/ui/e2e/` and run with Playwright against a real
Chromium. `KODAMA_E2E_SUITE` selects one isolated stack and its specs; every suite gets its own
ports, Miniflare dev registry, and persist directory under `packages/ui/test-results/`, so a run
never touches the developer's global registry or `packages/agents/.wrangler/state`, and a
concurrently running `pnpm dev:agents` is unaffected.

`installation.spec.ts` (suite `smoke`, the default) is the fast CI gate: a fresh installation
registers a provider credential, creates the first agent, sends a chat message and sees the
answer, pauses and resumes from settings, and — against the fake provider — proves a queued
follow-up is delivered exactly once, a fatally failed turn still runs its queued follow-up (the
recovery regression from [Alarms and recovery](agents.md#alarms-and-recovery)), and stop aborts a
running turn.

`e2e/full/` is the comprehensive serial suite for behaviours only the browser can show: composer
and queue states, streaming drafts, markdown rendering, focus and responsive layouts, routing and
multi-tab recovery, settings and credential flows, approvals and notifications, memory and usage
screens, and the tool rows. It keeps the generator's numeric file prefixes because the files
share one serial stack in that order; later scenarios assume earlier history. `e2e/random.spec.ts`
adds seeded random journeys on top of the same stack shape.

The remaining suites need a special stack and run in their own isolated state:
`e2e/connection-error/` starts the UI against an empty registry and enables the agents Worker
through a trigger file; `e2e/clock/` restarts the agents Worker with a dev clock offset for
approval expiry; `e2e/extract-origin/` shortens the extraction idle delay; `e2e/shared-origin/`
dispatches the scheduled handler and checks shared-space memory display; `e2e/slug-rename/`
renames the seeded agent's slug.

Run the CI-sized journey with `pnpm test:e2e` (or `pnpm --filter @kodama/ui test:e2e`). Run every
suite in order with `pnpm test:e2e:full`; that takes roughly an hour and is the scheduled nightly
run, not the pull-request gate. To run one suite directly, set `KODAMA_E2E_SUITE` and invoke
Playwright yourself: `KODAMA_E2E_SUITE=clock pnpm --filter @kodama/ui exec playwright test -c
playwright.config.ts`. CI installs Chromium, uploads `test-results` on failure, and the
`browser-e2e` job is required by `check`; `browser-e2e-full` only runs for the nightly schedule.

Model calls go to a local fake OpenAI-compatible provider (`e2e/fake-provider.ts`, streaming
Responses SSE with a `__control` surface for latency, request hold, and 401 injection) by default
— no network or API key needed, deterministic in CI. The agents Worker reaches it through the
dev-only `OPENAI_BASE_URL` override (`cloudflare.config.ts` fills it from
`KODAMA_E2E_OPENAI_BASE_URL` in development mode only; deployed vars leave it empty and
`createAgentModels` applies it only when set). With `KODAMA_E2E_OPENAI_KEY` set (for example loaded
via `op read` from 1Password) the fake is skipped and the real OpenAI API is used instead; the
fake-only steps skip in that mode.

Not covered here: the deployed Cloudflare Access check, the local CLI adapter
(`cli/*.test.ts`), web search/fetch providers or MCP servers, or an object crashing while a
model request is in flight, which the Vitest pool cannot reproduce from outside the object
(`src/agent/runtime/alarms.test.ts` covers that recovery from inside).

## Test scripts and Vite+

`vite-plus` is managed solely as a workspace dependency in `pnpm-workspace.yaml`, rather than
installing `vp` globally via mise. The `test` and `test:coverage` scripts call `vitest` directly
from the workspace `node_modules` (pinned in the pnpm catalog to the version `vite-plus` bundles),
while `lint` and `format` invoke the project-local `vp` binary through `pnpm`.

## Targeted runs and measurement

From the workspace root:

```sh
pnpm --filter @kodama/agents test --project node
pnpm --filter @kodama/agents test --project workerd
pnpm --filter @kodama/agents test src/agent/contact.service.test.ts
pnpm test:e2e
pnpm --filter @kodama/agents test --reporter=json --outputFile=/tmp/kodama-tests.json
```

Use the JSON report's per-file and per-case durations to find expensive fixtures. Compare
full-suite wall time on the same machine and keep the test/pass/skip counts constant.
Record CI measurements separately: local wall time is not a prediction of runner time.
Do not gain speed by sharing state between files, omitting tests, weakening storage coverage or
raising timeouts to hide failures.
