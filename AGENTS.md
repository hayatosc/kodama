# Repository Guidelines

Kodama runs one AI agent per Cloudflare Durable Object (`packages/agents`) and a SvelteKit
workspace UI (`packages/ui`). `pnpm check` is the gate: typecheck, type-aware Oxlint, Oxfmt,
`pnpm policy` and every test. Rules that a check enforces are not repeated here; read the
failing rule's message (`vite.config.ts` for Oxlint, `tools/policy/check.ts` for layer
boundaries, TSDoc, file names and deployment invariants).

## Where to look

- `docs/agents.md` before changing agent runtime, RPC, lifecycle, scheduling or the registry;
  `docs/memory.md` for memory; `docs/credentials.md`, `docs/mcp.md`, `docs/extensions.md`,
  `docs/usage.md` for those features; `docs/testing.md` before adding a test file;
  `docs/single-operator.md` for the trust boundary. Update the doc when behaviour it states changes.
- Shared test helpers and mocks: `packages/*/src/testing/`. Design tokens:
  `packages/ui/src/shared/styles/tokens.css`.

## Traps

- One Durable Object class only. Internal agents go in `DEDICATED_AGENTS`
  (`src/agent/dedicated/<name>/`, reserved names contain `:`), routed by `src/agent-object.ts`.
- SQL: put Reylo queries in `<domain>/queries/{get,list,insert,update,delete}_*.sql`, re-export
  them from `queries/index.ts`, then run `pnpm --filter @kodama/agents db:prepare` to regenerate
  `.d.sql.ts`. Object-SQLite migrations go in `sql/durable-object/migrations/` and in
  `localMigrations`.
- New agents test files run in workerd unless listed in `vitest.node.config.ts`.
- Credentials are for provider auth only: no output redaction, no env or file fallbacks.
- Keep working-agent and curator memory tool sets separate (`src/tools/memory/`).
- RPC input schemas live in `src/validation.ts` (valibot) and throw `TypeError`.
- UI: put multi-line `cn()`/`variants()` in `<script>` so Oxlint sees the classes. Prefer native
  elements (`<dialog>`, Popover API, customizable `<select>`), then `bits-ui`; reuse
  `#shared/ui/*` primitives; add no decoration nobody asked for. Stories sit beside components.

## Style

Prefer plain functions over classes (classes only for the Durable Object and `AgentService`).
English comments, only for a non-obvious "why". Conventional Commits.

## Commands

`mise install && pnpm install`, then `pnpm check`, `pnpm lint`, `pnpm format`, `pnpm test`,
`pnpm policy`. `pnpm dev:agents` needs `packages/agents/.dev.vars` with a 32-byte base64
`CREDENTIAL_KEK_V1`. Storybook: `pnpm --filter @kodama/ui storybook`.
