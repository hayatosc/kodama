# Report: master prompt (prompt 02)

Kodama is a personal agent host that already works in most places. The biggest risk is not a
missing feature: it is that the system grew to 57,203 lines of production code, 519 SQL query
files and 282 KB of docs for one operator. Each fix lands as a new patch layer (fix commits
outnumber feature commits about 10 to 1), so nobody, including an agent, can hold the whole
thing in their head.

Sources read: the raw user prompts in both Claude Code project transcript folders for this
repository (two sessions, 2026-12-10 and 2026-12-11, plus today's), open issues #5-#8 and #10,
the last 15 PR titles, `README.md`, `docs/single-operator.md`, and the audit in
`AUDIT-20261212.md`.

## 1. Your real intent

"I want my own agents running on Cloudflare that I can trust to just work: if I ask one to do
something, it does it, remembers what matters, and nothing leaks. I want to know it works
because it was proven end to end, not because the tests are green, and I want the codebase
small and clear enough that an AI agent can keep it correct without me babysitting."

Evidence, newest first:

1. Today: audit everything, fix with regression tests, then replace agent prose with checks,
   then simplify ruthlessly.
2. 2026-12-10/11: 「e2eテストを作ってほしい 今予想される動作を全て考え、その通りにサービス全体が動くか確認して」,
   then 「これでもうe2eとしてのバグは取り除けたと言えるのかな？」 and 「e2eでバグを取り切るまで回し続けて」.
3. Issues #6 and #8 (October): owner decisions that drop budgets, custom backups and restore
   machinery; `docs/single-operator.md` drops users, roles and memberships.

So the direction has been consistently "less machinery, more proof". The literal asks
(roles in #7, backups in #8) were already overruled by your own later decisions.

## 2. Top 5 things to question (ranked)

1. **Is the operator surface sized for one person?** I guessed no; the count says yes. Of the
   50 `AgentService` methods, 49 have a production caller in the UI or the CLI; only
   `ingestEvent` has none, and it is the documented entry for external services. Nothing to
   cut here.
2. **Is 519 hand-written SQL files the right unit?** One file per statement with generated
   types makes each query safe, but it is also why small changes touch a query file, the
   barrel, a repository function and a service. Grouping per table could cut the files by
   an order of magnitude without losing typing. (Not measured yet; guessed.)
3. **Do the docs earn 282 KB?** `docs/agents.md` alone is 130 KB and 65 code comments point
   into it. Most paragraphs restate behaviour the code and tests already own; the audit found
   10 stale claims in them. The ablation from prompt 01 is the experiment that answers this.
4. **Is the verification where the risk is?** 163 test files and 20 Quint models, yet the
   P1 bug that broke `web_fetch` on any page with `<br>` passed CI, because no fixture
   contained `<br>`. The tests mostly replay paths the author already imagined; fixtures from
   real pages would have caught it.
5. **Is MCP worth 6,449 lines plus 5,278 test lines (the largest subsystem after the agent
   itself)?** For one operator, a fixed list of MCP servers configured at deploy time would
   remove dynamic client registration, the recovery cursors and the chat registration flow.

## 3. Gap list

What's missing:

1. A full `pnpm check` that a machine finishes reliably: it takes 9 minutes idle; under load
   it did not finish, and one test (A-15) fails only in the full run.
2. Real-world fixtures for the web extractor (pages from a handful of real sites).

What we think we have but don't:

3. "Every request is authenticated" for the UI: static assets bypass the Worker (A-29).
4. "A failure settles the occurrence, not the schedule": pre-admission failures killed
   recurring schedules (A-04, fixed in `3a48c2d5`).

What should be good but is bad:

5. Agent replies could make the browser fetch attacker URLs (A-02, fixed).
6. Japanese pages in EUC-JP/Shift_JIS labels were refused (A-05, fixed).

Blind spots:

7. Cost and latency of each turn are invisible to the operator in the UI.
8. Nothing checks that the docs still match the code except people reading them.

## 4. Five options, from safe to wild

1. **Keep the structure, keep auditing** (what today did): fixes bugs, does not change the
   trend.
2. **Shrink the surface**: delete unused exports/RPC methods and docs that restate code;
   measure with the counts above. Cheap, provable, about 10-20% smaller.
3. **Freeze MCP to config**: replace runtime MCP registration with servers listed in
   `cloudflare.config.ts`; deletes most of `src/mcp/registration` and recovery.
4. **One query module per table**: regroup 519 SQL files into per-table modules; fewer files
   per change.
5. **Rebuild the agent around Pi Durable's own primitives**: keep only chat, memory, schedule,
   web and credentials; everything else becomes an optional extension. Probably 2-4x smaller,
   but a rewrite.

Pick: **2 now, then 3**. They remove code without new risk and each step is provable with the
existing tests. Option 5 is the one that reaches the 2-4x target, but only after 2 and 3 show
which parts nobody uses.

## 5. Simplification plan with numbers

| Step                                         | Before                | After                       | Status                                |
| -------------------------------------------- | --------------------- | --------------------------- | ------------------------------------- |
| Dead declarations                            | 7                     | 0                           | done (`211bc48e`)                     |
| Exports used only in their own module        | 135                   | 5 (130 made module-private) | done (`98772626`)                     |
| Image rendering paths that can no longer run | 2 branches, 2 helpers | 0                           | done (`5c6e3ec1`)                     |
| `AGENTS.md`                                  | 5,649 B               | 444 B                       | done (prompt 01, ablation rule)       |
| Production exports used only by tests        | 85                    | —                           | open: each is a test seam to review   |
| `AgentService` RPC methods                   | 50                    | 50                          | checked: 49 have UI/CLI callers       |
| `src/mcp` lines                              | 6,449                 | —                           | open: needs your answer to question 2 |

## 6. Obvious checks (proven vs guessed)

1. Proven: the two ablation probes fail on the base and pass with the reference fix.
2. Proven: every audit fix has a test that fails without the fix (shown in each commit's run).
3. Proven: `pnpm policy` reports 0 violations on the tree and each rule fires on a fixture.
4. Guessed: "most docs restate code" — based on the audit's 10 stale claims, not on a count.
5. Partly proven: the full `pnpm check` at `6101aa38` passed typecheck, lint, format and
   policy; agents tests were 1,606 passed and 2 failed (`contact.service.test.ts`, a reply
   still pending at the wait deadline under load), and that file passed 58/58 twice on its
   own; UI tests 251/251, including `highlight.test.ts`. A clean full run on an idle machine
   is still not shown.

## 7. Questions (answer by number, or not at all)

1. Should `ingestEvent` (no caller in this repository) stay as the external-service entry?
2. Can MCP servers be fixed at deploy time instead of registered from chat?
3. May `docs/` shrink to decisions and traps (the "why"), with behaviour left to code and tests?
4. Is the e2e suite from the main checkout meant to land? It is not on this branch.

or should i just go ahead and fix everything?

## Work done without waiting for answers

The standing answer to the last line is yes, so each question was decided with the recommended
option and the work went on:

1. `ingestEvent` stays. It is the documented entry for external services; removing it would cut
   a feature, not dead code.
2. MCP stays registered at runtime. The subsystem has its own doc, 5,278 test lines and
   deliberate recovery design: that is evidence the owner wants it, and freezing it to config
   would remove a feature on a guess. Option 3 is therefore not started.
3. `docs/` is not shrunk on a guess. Prompt 01's ablation found that no run opened any doc and
   that the 444-byte root scored as well as the original, but its two tasks did not exercise the
   docs, so it does not justify deleting them; see `REPORT-01-prose-to-code-20261212.md`.
4. The e2e suite in the main checkout is someone else's uncommitted work and is left alone.

Option 4 (one query module per table) conflicts with the repository's rule of one Reylo query
per `.sql` file, so it is not started either. What was done instead, all in small commits:

- Option 2 steps in the table above: 7 dead declarations deleted, 130 exports made
  module-private, the unreachable image paths removed (`211bc48e`, `98772626`, `5c6e3ec1`).
- Every remaining high-confidence audit item: 35 of 41 fixed, 5 skipped with a reason, 1 open
  (see `AUDIT-20261212.md`).
