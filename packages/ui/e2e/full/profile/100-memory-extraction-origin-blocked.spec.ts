/**
 * MEMORY ORIGIN 会話から (extraction) - blocked-timing verdict
 * (§2.2, Appendix 105).
 *
 * Documentation verdict only: this file is an assertion-free
 * test.fixme and claims no browser coverage of the 会話から origin.
 * The evidence chain below is the deliverable; do not plan a
 * >10-minute sleep test for it.
 *
 * Origin / producer:
 * - UI word map: MEMORY_ORIGIN_WORDS extraction='会話から'
 *   (profile.ts:36-41).
 * - The only extraction-origin producer is memory_write inside an
 *   extract job: origin 'extraction' plus the read_entries citation
 *   requirement sourceEntryFrom > job.afterEntry
 *   (extraction/records.ts:50-57).
 * - Extract job prompt: 'Job: extract, ... Call read_entries ...
 *   cite entries ... call finish_extraction'
 *   (dedicated/memory/config.ts jobPrompt:149-154); read_entries
 *   pages '#<id> <role>: <text>' ending '(end of entries, through
 *   #N)' (tools/memory/curator/entries.ts:14-31).
 * - Drain-on-enqueue: YES for extract (not the blocker).
 *   MemoryAgent.onEnqueue enqueues then starts the coalescing drain
 *   for every job kind (dedicated/memory/agent.ts:154-158;
 *   runner.ts drainJobs:136-158), so a queued extract job runs
 *   immediately, sequentially, like remember.
 *
 * Trigger floor / no sooner path:
 * - EXTRACT_IDLE_DELAY_MS=600_000 after idle, only if activity is
 *   pending (agent/memory.service.ts:24,66-70); runExtraction
 *   enqueues extractionJobs(checkpoint..latest) only when that
 *   alarm fires while idle (:83-119).
 * - markActivity resets the floor on every new send (:57-60), so
 *   each chat turn restarts the 10-minute idle floor.
 * - NO manual RPC/UI trigger: AgentService (src/index.ts) exposes
 *   no extract/enqueue/consolidate method (the memories() read at
 *   :663 is the only memory read; enqueue is reached only
 *   internally via AGENTS.getByName(MEMORY_AGENT_NAME).enqueue from
 *   memory.service.ts:116, remember.service.ts:40, and the prune
 *   path agent.ts:986); workspace.remote.ts agentOperations
 *   (:85-98) is read-only, and packages/ui/src has zero
 *   consolidate/extract trigger hits.
 * - Prune-path enqueue (agent.ts:982-989) needs storage over the
 *   prune threshold (>1 GiB, docs/memory.md Pruning) - unreachable
 *   in a browser test.
 * - Latency arithmetic: earliest 会話から record >= 600s idle floor
 *   + drain latency after the LAST send; any poll-send resets the
 *   floor. A browser scenario would be a >10-minute sleep with
 *   timeout >900s - prohibited design (SPEC section 11 lists
 *   memory extraction timing as out of scope).
 *
 * Would-be fake script for a future fixture (recorded, NOT planned
 * as a scenario): detect an extract turn by toolNames including
 * 'read_entries' AND lastUserText containing 'Job: extract,';
 * step 0 emit read_entries{}; step >=1 parse cited entry ids from
 * the read_entries tool result and emit memory_write with parsed
 * sourceEntryFrom/sourceEntryTo (citations mandatory,
 * records.ts:53); next step emit finish_extraction{lastEntryId:
 * through}; then a text echo settles the job persisted. Checkpoint
 * is per-agent global, so any future attempt must scope by unique
 * token and never assert global counts.
 *
 * Verdict: [ブロック: idle+10min extraction floor, no manual
 * trigger]. Fake-curated remember (84/85) covers 依頼から only; no
 * round-4 scenario claims 会話から coverage.
 * Round-5 recheck: see scenario 111
 * (111-memory-extraction-clock-verdict.spec.ts,
 * 111-memory-extraction-clock-verdict.spec.ts) — verdict rechecked round 5,
 * permanent blocked-timing.
 * Round-6 update: extraction origin is now covered by scenario 117
 * (117-memory-extraction-origin.spec.ts, e2e/extract-origin/) via the
 * extract-idle-delay seam (KODAMA_EXTRACT_IDLE_DELAY_MS=1000 on the
 * dedicated extract stack) + fake-extract scripting; this file remains
 * the pre-seam blocked-timing verdict record.
 *
 * @module
 */
import { test } from '@playwright/test'

test.describe
  .serial('7. Profile panel - reservations and memory (scheduled failure, memory origins)', () => {
  test.fixme('MEMORY ORIGIN 会話から (extraction) - blocked-timing verdict', async () => {})
})
