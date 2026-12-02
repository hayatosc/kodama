# Repository Guidelines

## Workspace Layout

pnpm monorepo (`packages/agents`, `packages/ui`) plus `design/` (design-system export, not a workspace package). Detailed architecture lives in `docs/` (`agents.md`, `memory.md`, `testing.md`, `mcp.md`, `single-operator.md`, `credentials.md`); keep docs in `docs/`, not inside packages.

### `packages/agents/` (Cloudflare Durable Objects + D1 + R2)

- `src/index.ts`: single default RPC entrypoint (`AgentService`); admits only registered working agents by UUID.
- `src/agent-object.ts`: single Durable Object class (`AgentObject`, exported as `Agent`) routing to working agents or `DEDICATED_AGENTS` (`src/agent/dedicated/<name>/`, reserved name with `:`). Never add another DO class or binding for a dedicated agent or a separate `WorkingAgent` class.
- `src/lib/`: pure helpers importing nothing else from `src/`.
- `src/agent/`: `Agent` DO, services, `runtime/` (shared execution helpers only; never imports agent/dedicated layers), and `local-db/` (DO SQLite migrations in `sql/durable-object/migrations/`, also listed in `localMigrations` in `src/agent/local-db/local.ts`).
- `src/control-plane/`: `MANAGEMENT_DB` repositories/services/models (`workflows/` sits at top with entrypoint; rest imports no agent code).
- `src/memory/`: `MEMORY_DB` (`store/`), `extraction/`, `working/`, `archive/` (R2), `prune/`, `consolidation.service.ts`, `shared.service.ts`, `jobs.ts`, `skills.ts`. Never imports `src/agent/` or `src/tools/`.
- `src/credentials/`: encrypted vault, grants, health, resolution. Credentials are for provider auth only; never add output redaction or env/file fallbacks.
- `src/tools/`: model-facing tools (`web/`, `contact.ts`, `memory/working.ts`, `memory/curator/`). Keep working vs. curator tool sets separate; never construct SQL queries or import agent classes here.
- `src/validation.ts` (valibot RPC schemas throwing `TypeError`), `src/protocol.ts` (use type-only imports).

**Agents architecture rules:**

- Prefer plain functions over classes (classes only for DOs and `AgentService`); keep files cohesive and storage minimal.
- **SQL encapsulation (enforced by Oxlint):** put Reylo queries (`{get,list,insert,update,delete}_*.sql`) in `<domain>/queries/`, re-export from `queries/index.ts`, and import `queries/index.ts` only from `*.repository.ts` (only `local.ts` may import `0000_init.sql?raw`).

### `packages/ui/` (SvelteKit 3 + Tailwind CSS v4 + rsvelte)

- Feature-Sliced Design: `app` → `pages` → `widgets` → `features` → `entities` → `shared` via `#app/*` … `#shared/*` (same-layer slices only via `@x`).
- Data shapes come from `@kodama/agents/protocol` with `import type` only; never import agents code. Story mocks and `AgentEvent` builders live in `src/testing/` (`#testing/*`).
- `src/app/styles/index.css`: Tailwind v4 + `kiso.css` reset, locked `@theme inline` tokens, `@custom-variant`s, small `@utility` helpers, and bare `@layer base` defaults (no `[data-slot]` rules or `@apply`).
- `src/shared/styles/tokens.css`: copy of `design/tokens.css` without CDN font imports (`tokens.test.ts` checks parity; Oxfmt ignores it).
- `src/shared/ui/`: native elements first (`<dialog>`, Popover API, customizable `<select>`, `switch`), `bits-ui` otherwise. Style via Tailwind classes (`cn()` / `variants()` from `#shared/lib/utils.js`, shared presets in `#shared/lib/styles.js`), lucide icons (never hand-written SVG), and no `<style>` blocks except agent illustrations (`Bird`, `Birdhouse`, `AgentAvatar`) and `Prose`.
- Oxfmt sorts Tailwind classes; Oxlint (`better-tailwindcss` + `no-restricted-imports` in `vite.config.ts`) enforces `@theme`-only classes, logical horizontal properties, and bans arbitrary `px`/colors/`z-[...]`, `dark:`, `transition-all`, `h-screen`, `backdrop-blur`, and legacy class libs. Put multi-line `cn()`/`variants()` in `<script>` so Oxlint checks them, reuse `#shared/ui/*` primitives instead of styling raw elements, and never add decorations outside `design/`.
- Stories live beside components as `<Name>.stories.svelte`. Update `design/` in the Design System artifact first, then export.

## Commands

Toolchain is pinned in `mise.toml` (Node 24, pnpm 12.14.0). Run `mise install`, then `pnpm install`.

- `pnpm check` — typecheck (`tsrs` + `rsvelte-check --tsgo`), type-aware Oxlint, Oxfmt check, and tests (`pnpm typecheck:compat` runs `tsc` for agents).
- `pnpm lint` / `pnpm format` — Oxlint / Oxfmt (including `.svelte`) via `vite-plus`.
- `pnpm test` — workspace Vitest suites (`packages/agents` also has `pnpm test:coverage`).
- `pnpm dev:agents` — local Worker RPC (requires `packages/agents/.dev.vars` with 32-byte base64 `CREDENTIAL_KEK_V1`).
- `pnpm --filter @kodama/ui storybook` / `build-storybook` — Storybook mockups.
- `pnpm --filter @kodama/agents db:prepare` / `cf:types` — rebuild Reylo `.d.sql.ts` / Worker types.

## Style, Testing & Security

- **TypeScript:** strict, 2 spaces, single quotes, no semicolons, trailing commas, 100 cols. Never use `any`, type assertions (`as T` except `as const`), `!`, or `@ts-*` suppressions; fix types instead of weakening lint rules.
- **Docs & Naming:** English comments/docs. TSDoc `@module` header per file and `/** */` on exports. `camelCase` functions, `PascalCase` types/Svelte components, `kebab-case` TS filenames (`.repository.ts` / `.service.ts`).
- **Tests:** Vitest (`vite-plus/test`), colocated `<module>.test.ts`, shared helpers only in `src/testing/` (never imported by production code).
- **Commits:** Conventional Commits (e.g., `refactor(ui): ...`).
- **Security:** Never commit `.dev.vars`, credentials, or `.cloudflare/`. Only `CREDENTIAL_KEK_V1` belongs in Worker secrets; only `packages/agents` binds D1 (UI reaches management data solely through `AgentService`).
