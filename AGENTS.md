# Repository Guidelines

pnpm monorepo (`packages/agents`, `packages/ui`). Detailed architecture lives in `docs/` (`agents.md`, `memory.md`, `testing.md`, `mcp.md`, `single-operator.md`, `credentials.md`); keep docs in `docs/`, not inside packages.

`pnpm check` is the gate: typecheck, type-aware Oxlint (`vite.config.ts`), Oxfmt, `pnpm policy` (`tools/policy/check.ts`), and every test. Rules enforced mechanically are not repeated here; read the failing rule's message.

## Workspace Layout & Design Rules

### `packages/agents/` (Cloudflare Durable Objects + D1 + R2)

- `src/index.ts`: single RPC entrypoint (`AgentService`); `src/agent-object.ts`: single Durable Object class (`AgentObject`, exported as `Agent`) routing working agents and `DEDICATED_AGENTS` (`src/agent/dedicated/<name>/`).
- Layers: `src/lib/` (pure helpers), `src/agent/` (`runtime/`, `local-db/`), `src/control-plane/` (`MANAGEMENT_DB`, with `workflows/` at top), `src/memory/` (`MEMORY_DB`, R2 archive), `src/credentials/`, `src/tools/`, `src/validation.ts`, `src/protocol.ts`.
- Prefer plain functions over classes (classes only for DOs and `AgentService`); keep files cohesive and storage minimal.
- Credentials are for provider auth only; never add output redaction or env/file fallbacks.
- Keep working vs. curator tool sets separate; never construct SQL queries in `src/tools/`.

### `packages/ui/` (SvelteKit 3 + Tailwind CSS v4 + rsvelte)

- Feature-Sliced Design: `app` → `pages` → `widgets` → `features` → `entities` → `shared` via `#app/*` … `#shared/*` (same-layer slices only via `@x`). Story mocks live in `src/testing/` (`#testing/*`).
- `src/shared/styles/tokens.css` is the design token source of truth (Oxfmt ignores it); `src/app/styles/index.css` holds `@theme inline` tokens and `@layer base` defaults (no `[data-slot]` rules or `@apply`).
- Prefer native HTML elements (`<dialog>`, Popover API, customizable `<select>`, `switch`), `bits-ui` otherwise. Reuse `#shared/ui/*` primitives, style with Tailwind classes via `cn()`/`variants()` in `<script>`, use `lucide` icons instead of hand-written SVG, and avoid `<style>` blocks outside illustrations and `Prose`.
- Stories live beside components as `<Name>.stories.svelte`.

## Commands

Toolchain is pinned in `mise.toml` (Node 24, pnpm 12.14.0). Run `mise install`, then `pnpm install`.

- `pnpm check` — typecheck, type-aware Oxlint, Oxfmt check, `pnpm policy`, and tests (`pnpm typecheck:compat` runs `tsc` for agents).
- `pnpm --filter @kodama/agents db:prepare` / `cf:types` — rebuild Reylo `.d.sql.ts` / Worker types (required before typecheck/lint on a fresh clone).
- `pnpm dev:agents` — local Worker RPC (requires `packages/agents/.dev.vars` with 32-byte base64 `CREDENTIAL_KEK_V1`).
- `pnpm --filter @kodama/ui storybook` / `build-storybook` — Storybook mockups.
- `pnpm test:e2e` — Playwright browser end-to-end tests in `packages/ui` (real UI and agents dev servers; the fast CI gate).
- `pnpm test:e2e:full` — every browser suite (comprehensive, edge stacks, random); runs nightly, not on pull requests.

## Conventions

- Write comments and docs in English. Use Vitest (`vite-plus/test`) with colocated `<module>.test.ts`.
- Browser end-to-end scenarios live in `packages/ui/e2e/` (Playwright against the real UI and agents dev servers; `docs/testing.md` — End-to-end scenarios).
- Use Conventional Commits (e.g., `refactor(ui): ...`).
