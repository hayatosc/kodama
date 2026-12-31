# Repository Guidelines

pnpm monorepo (`packages/agents`, `packages/ui`). `pnpm check` is the gate: typecheck, type-aware Oxlint (`vite.config.ts`), Oxfmt, `pnpm policy` (`tools/policy/check.ts`), and tests.

## Workspace Layout & Rules

### `packages/agents/` (Cloudflare Durable Objects + D1 + R2)

- `src/index.ts`: single RPC entrypoint (`AgentService`); `src/agent-object.ts`: single Durable Object class (`AgentObject`, exported as `Agent`).
- Layers: `src/lib/`, `src/agent/` (`runtime/`, `local-db/`, `scheduling/`, `contact/`), `src/control-plane/` (`MANAGEMENT_DB`, `workflows/`), `src/memory/` (`MEMORY_DB`, R2 archive), `src/credentials/`, `src/mcp/`, `src/tools/`, `src/contracts.ts`, `src/validation.ts`, `src/protocol.ts`.
- Prefer plain functions over classes (classes only for DOs and `AgentService`).
- Credentials are for provider auth only; never add output redaction or env/file fallbacks.
- Keep working vs. curator tool sets separate; never construct SQL queries in `src/tools/`.

### `packages/ui/` (SvelteKit 3 + Tailwind CSS v4 + rsvelte)

- Feature-Sliced Design: `app` → `pages` → `widgets` → `features` → `entities` → `shared` (`api/`, `config/`, `lib/`, `server/`, `styles/`, `ui/`) via `#app/*` … `#shared/*` (same-layer slices only via `@x`). Story mocks live in `src/testing/` (`#testing/*`).
- `src/shared/styles/tokens.css` is the design token source of truth (Oxfmt ignores it); `src/app/styles/index.css` holds `@theme inline` tokens and `@layer base` defaults (no `[data-slot]` rules or `@apply`).
- Prefer native HTML elements (`<dialog>`, Popover API, customizable `<select>`, `switch`), `bits-ui` otherwise. Reuse `#shared/ui/*` primitives, style with Tailwind classes via `cn()`/`variants()` in `<script>`, use `lucide` icons, and avoid `<style>` blocks outside illustrations and `Prose`.
- Stories live beside components as `<Name>.stories.svelte`.
- Do not render information that is unnecessary for the user—it gets in the way (avoid internal IDs, hashes, raw error codes, or backend/protocol details; format errors through `formatFailureReason` / `mcpFailureWords` and MCP tool names through `formatToolDisplayName`).
- Agent events reach the workspace over raw SSE (`GET /api/events`, one `EventSource`), not `query.live`: its latest-wins delivery drops the `text_delta`/`thinking_delta` events the transcript applies one by one. When any upstream ends, the merged stream closes on purpose so the client reconnects with fresh snapshots.

## Commands

Toolchain is pinned in `mise.toml` (Node 26, pnpm 12.31.0). Run `mise install && pnpm install && pnpm --filter @kodama/ui exec playwright install chromium`. Quint downloads its Rust evaluator on first use.

- `pnpm check` — typecheck, lint, format check, policy, and tests (`pnpm typecheck:compat` runs `tsc` for agents).
- `pnpm --filter @kodama/agents db:prepare` / `cf:types` — rebuild Reylo `.d.sql.ts` / Worker types.
- `pnpm dev:agents` — local Worker RPC (requires `packages/agents/.dev.vars` with 32-byte base64 `CREDENTIAL_KEK_V1`).
- `pnpm --filter @kodama/ui storybook` / `build-storybook` — Storybook.
- `pnpm test:e2e` / `pnpm test:e2e:full` — Playwright browser E2E suites in `packages/ui/e2e/suites/` (harness helpers in `packages/ui/e2e/support/`).

## Conventions

- Use English for docs and Conventional Commits (e.g., `refactor(ui): ...`).
- Use Vitest (`vite-plus/test`) with colocated `<module>.test.ts`.
