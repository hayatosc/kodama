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

## What was done

- **Inventory and classification.** `AGENTS.md` 5,649 B, `README.md` 21,467 B,
  `packages/ui/README.md` 23,756 B, `docs/` 8 files, 281,846 B. Each `AGENTS.md` rule was sorted
  into: enforceable by a check, a pointer to a doc, a trap a check cannot catch, or a restatement.
  No plan/archive folders or PR captures besides the measured-result section of `docs/testing.md`
  (deleted). Open issues #5-#8 and #10 were read (read-only); nothing to delete there.
- **Enforce first.** `tools/policy/check.ts` (`pnpm policy`, part of `pnpm check` and CI) checks
  layer import boundaries, TSDoc headers and exports, kebab-case names, the Svelte `<style>` and
  `<svg>` exceptions, one Durable Object class, `CREDENTIAL_KEK_V1` as the only secret, no D1 in
  the UI, `localMigrations`, docs location and tracked plan folders (`plans/`, `archive/`,
  `notes/`, which CI now blocks). 7 fixture tests show each rule fires.
- **Prune.** `AGENTS.md` 5,649 B → 2,485 B router (B, `7ae0a45`) → 444 B (C, `5cf457f3`,
  applied by the rule below). Overall: -92%.

## Ablation result

All 18 runs finished and were scored (code at `7603b17`, model `sonnet`, one run at a time after
the first batch). Runs cut short by the account usage limit or a full disk were discarded and
rerun from a fresh snapshot; such runs never reached a scorable state, so no partial run was
scored.

| Condition   | Runs | Median score | Min score | Median tool calls | Median files read | Docs opened | Hit 45-min timeout |
| ----------- | ---- | ------------ | --------- | ----------------- | ----------------- | ----------- | ------------------ |
| A (5,649 B) | 6    | 10           | 10        | 17.0              | 5.5               | 0           | 1                  |
| B (2,485 B) | 6    | 10           | 10        | 10.5              | 6.5               | 0           | 2                  |
| C (444 B)   | 6    | 10           | 10        | 10.0              | 5.0               | 0           | 0                  |

- Every run passed the hidden probe, typecheck, lint, format, policy and its own test, and the
  blind `codex` judge gave every diff 2/2. Timed-out runs had finished the fix and were waiting on
  their final `pnpm check`.
- **Transcript audit:** no run in any condition opened a file under `docs/` or any Markdown file.
  Agents went straight to the code (`grep`, `sed -n`, `cat` of `.ts`/`.sql`). The instruction text
  was loaded (as `CLAUDE.md`) but its pointers were never followed.
- **Prune rule applied:** A does not beat B by 2 (10 vs 10), and B does not beat C by 2 (10 vs
  10), so `AGENTS.md` is reduced to C.

## What this does and does not show

- Shown: for these two bug fixes, the 444-byte root does as well as the 5,649-byte original on
  every measured axis, and agents did not read the docs the longer files point to.
- Not shown: the tasks did not touch any of B's "traps" (SQL query layout and `db:prepare`,
  dedicated agents, credential rules, memory tool sets, UI conventions). The score ceiling (every
  run 10/10) means the experiment could not detect a benefit there. A follow-up with tasks that
  exercise those traps would test whether any of them should return; the pointers live on in
  `git show 7ae0a45:AGENTS.md`.
- Wall time is not comparable across conditions: the C runs ran later on a less loaded machine.
- Cost per run is not reported: the transcript's cost field covers only the last result event.
- Data loss: the first, already graded C-T1-1 record was deleted by a cleanup mistake; C-T1-1 was
  rerun and the table uses the rerun. The earlier run had scored 8/8 on
  the automated checks and was never judged.
- Harness and raw data (transcripts, diffs, grades, judge mapping): `~/claude-ablation-20261212/kodama/`.
