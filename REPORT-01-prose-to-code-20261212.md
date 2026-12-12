# Report: replace agent-facing prose with code (prompt 01)

## Pre-registration (committed before any ablation run)

Text under test: the root instruction file. The replicate harness (`claude -p`) does not
auto-load `AGENTS.md` (checked: a codeword placed only in `AGENTS.md` was not seen; the same
codeword in `CLAUDE.md` was), so each snapshot carries the condition's text as `CLAUDE.md` and
has no `AGENTS.md`.

- **A**: the original `AGENTS.md` (5,649 bytes, commit `cd9d29e`).
- **B**: the pruned router `AGENTS.md` (2,485 bytes, commit `7ae0a45`).
- **C**: minimal root only: the first paragraph of B (the `pnpm check` gate and where checks
  live).

Everything else is identical: code at commit `7603b17`, `docs/` present on disk, no `.git`,
no audit/report files. Same model (`sonnet`), same prompt, `--setting-sources project`, no MCP
servers. The user-level `~/.claude/CLAUDE.md` is loaded in every run (cannot be disabled with
OAuth auth); it is the same in all conditions.

Tasks (real open audit items, written as issues without the fix):

- **T1** (A-19): `nextScheduleWake` can miss the earliest wake when an active scheduled task has
  a NULL `next_due`.
- **T2** (A-17): `AgentService.usage()` silently ignores unknown query keys.

Score per run, 0-10:

- 3: hidden probe test passes (probe verified: fails on base, passes with the reference fix);
- 1 each: agents typecheck, `pnpm lint`, `pnpm format:check`, `pnpm policy` (4);
- 1: the run added or changed a colocated `*.test.ts` that passes;
- 0-2: blind judge (a different model family, `codex`), seeing only the neutral-labelled diff.

3 replicates per condition per task (18 runs).

**Prune rule.** Pool both tasks (6 runs per condition). Keep a larger text set only if its
median score beats the next smaller set's median by at least 2 points: if A does not beat B by
2, B stays (A is not restored); if B does not beat C by 2, `AGENTS.md` is reduced to C.

## Status (stopped at the usage limit)

Done:

- Inventory: `AGENTS.md` 5,649 B, `README.md` 21,467 B, `packages/ui/README.md` 23,756 B,
  `docs/` 8 files, 281,846 B. No plan/archive folders or PR captures besides the measured-result
  section of `docs/testing.md` (deleted). Open issues #5-#8 and #10 were read; nothing to delete.
- Enforce first: `tools/policy/check.ts` (`pnpm policy`, in `pnpm check` and CI) now checks
  layer import boundaries, TSDoc headers/exports, kebab-case names, the Svelte `<style>`/`<svg>`
  exceptions, one Durable Object class, `CREDENTIAL_KEK_V1` as the only secret, no D1 in the UI,
  `localMigrations`, docs location and tracked plan folders. 7 fixture tests prove each rule fires.
- Prune: `AGENTS.md` 5,649 → 2,485 bytes (-56%).
- Probes verified: both fail on the base and pass with the reference fix.

Not done (unverified):

- The ablation was stopped after 3 of 18 runs (A-T1-1 1,427 s, B-T1-1 timed out at 2,700 s,
  C-T1-1 1,391 s; three T2 runs were killed mid-way). Nothing was graded or judged, so the
  prune rule has **not** been applied; B stays as committed. Harness to resume:
  `~/claude-ablation-20261212/kodama/` (`run.sh`, `grade.sh`, `judge.sh`, `queue.txt`).
  Replicates spend most of their time in a full `pnpm check`; a shorter per-run check would
  make the ablation affordable.
- Prompt 02 (master prompt) was only started: unused-code counts (7 dead declarations,
  135 exports used only in their own file, 85 production exports used only by tests).
