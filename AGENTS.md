# Repository Guidelines

pnpm monorepo (`packages/agents`, `packages/ui`). `pnpm check` is the gate: typecheck, type-aware Oxlint (`vite.config.ts`), Oxfmt, `pnpm policy` (`tools/policy/check.ts`), and tests.

## Workspace Layout & Rules

### `packages/agents/` (Cloudflare Durable Objects + D1 + R2)

5-layer DAG (`entrypoints/` → `usecases/` → `domains/` → `protocol/` → `shared/`), enforced by `tools/policy/check.ts` and `vite.config.ts`:

- `src/index.ts`: thin barrel re-exporting `entrypoints/worker.ts`.
- `src/entrypoints/`: `worker.ts` (`AgentService` RPC entrypoint) and `durable-object.ts` (`AgentObject` single DO router).
- `src/usecases/`: flat cross-domain workflows (`consistency.ts`, `presets.ts`, `purge.ts`, `reconcile.ts`, `seed.ts`, `settings-migration.ts`, `usage-sync.ts`).
- `src/domains/`:
  - `registry/`: `MANAGEMENT_DB` ledger, agents/lifecycle/work/main-agent/handoff, config versions, audit, usage, `web-search.ts`, presets.
  - `agent/`: `agent.ts` (DO facade), `extensions/` (`memory`, `outbox`), `chat/` (`admission`, `inbox`, `outbox`, `owner-urls`, `notifications`), `approvals/` (`approval-resume`, `choices`, `permissions`), `runtime/` (`events.ts`, `stream.ts`, `guard.ts`, `history.ts`, alarms, config-apply, pruning, usage, diagnostics), `scheduling/`, `contact/`, `storage/` (DO local DB: `db.ts`, `approvals.ts`, `known-urls.ts`, ...).
  - `workspaces/`: multi-agent group chat workspaces (`object.ts`, `directory.ts`, `workspaces.ts`, `discovery.ts`, `handoff.ts`, `files.ts`, `selector.ts`, `reply.ts`, `views.ts`, `work/`, `storage/`).
  - `reviews/`: PR review engine and sessions (`diff.ts`, `engine.ts`, `prompts.ts`, `step.ts`, `suggestion.ts`, `tools.ts`, `session.ts`, `review.ts`, `turn.ts`).
  - `memory/`: `MEMORY_DB`, R2 archive, `curator-host/`, `working/`, `extraction/`, `prune/`, `store/`, `workspace-memory.ts`, `shared-space.ts`, `workspace-discovery.ts`.
  - `mcp/`: `registration/`, `authorization/`, `connection/`, `invocation/`, `presets.ts`.
  - `credentials/`: provider auth vault, refresh (`chatgpt-refresh.ts`, `oauth-refresh.ts`), subscription login.
  - `capabilities/`: `web/`, `code/`, `memory/`, and tool definitions (no SQL/`queries/` imports).
- `src/protocol/`: domain-split schemas/contracts (`attachments.ts`, `avatar.ts`, `contracts.ts`; barrel at `src/protocol.ts`).
- `src/shared/`: bottom-layer pure utilities (`http/{stream,url}.ts`, errors, deadline, uuid; imports nothing outside `src/shared/`).
- `cli/`: Node.js CLI and local OAuth login flows (no `node:http` in `src/`).
- Prefer plain functions over classes (classes only for DOs and `AgentService`).
- Prefer concise 1–2 word filenames relying on folder context; avoid `.service`/`.repository`/`.pbt`/`.oracle`/`.itf`/`.concurrent` suffixes (use `<name>-db.ts` only when a large module splits its DB queries out).
- Credentials are for provider auth only; never add output redaction or env/file fallbacks.

### `packages/ui/` (SvelteKit 3 + Tailwind CSS v4 + rsvelte)

- Feature-Sliced Design: `app` → `pages` → `widgets` → `features` → `entities` → `shared` (`api/`, `config/`, `lib/`, `server/`, `styles/`, `ui/`) via `#app/*` … `#shared/*` (same-layer slices only via `@x`). Story mocks live in `src/testing/` (`#testing/*`).
- Key module map:
  - `pages/`: `app-shell/` (`AppShell` route coordinator), `agent-chat/` (`AgentChat`, `HandoffCards`), `workspace/` (`WorkspacePage`, `WorkspaceCreateDialog`), `reviews/` (`ReviewsPage`, `Reviews`), `mcp-auth/` (`/auth/mcp/*`), `settings/` (thin `SettingsDialog` shell).
  - `widgets/`: `app-shell/` (`workspace.remote.ts`, `initial-reads.ts`, `view-models.ts`), `agent-sidebar/` (`ModeSwitch`, `Sidebar`), `profile-panel/`, `chat-transcript/`, `workspace-members-panel/`, `workspace-work-panel/` (`WorkPanel`, `WorkDecision`, `WorkFileLinks`, `FilePanel`, `WorkspaceFilePreview`), `settings-sections/` (`agents/`, `credentials/`, `mcp/`, `usage/`, `audit/`, `consistency/`, `api/`, `model/`, `assets/`).
  - `features/`: `compose-message/`, `resolve-tool-call/`, `preview-artifact/`, `manage-agent/`.
  - `entities/`: `agent/`, `workspace/` (`member-selection`, `workspace-state`, `work-assignee`, `work-request`), `message/`, `mcp/` (`McpServerIcon`), `activity/`, `artifact/`.
  - `shared/`: `api/query-refresh.ts` (includes `readAgain`), `lib/{last-value,optimistic,link-click}.ts`, `server/{auth.server,cf-access,mcp-oauth.server,mcp-sync.server,reviewer-*}.ts`.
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
