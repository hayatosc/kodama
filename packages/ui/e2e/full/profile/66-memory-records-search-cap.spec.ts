/**
 * Memory records search/cap banner — superseded by scenarios 84/85 (§7).
 *
 * Design-blocked in round 2 for lack of a memory-seed fixture (no public RPC
 * inserted memory_records, fake task_write wrote task_progress only, and an
 * unscripted fake remember never called memory_write, so the Memory-agent
 * job settled declined). That block is now resolved at the fixture layer by
 * fake-curated-memory (e2e/fake-provider.ts: curator requests offering
 * memory_write emit a memory_write parsed from the remember job's Candidate
 * JSON), but this round-2 file stays a pointer instead of duplicating the
 * implementation:
 * - Scenario 84 (full/profile/84-memory-curated-materialization.spec.ts)
 *   proves one record materializes with the §7 row shape and search.
 * - Scenario 85 (full/profile/85-memory-cap-banner-search.spec.ts) seeds
 *   >=51 records and proves the cap banner, latest-50 search scope,
 *   oldest-token exclusion, and reload stability.
 * No assertions were weakened here: this file claims no coverage, 84/85 own
 * the §7 assertions (banner exactly
 * '最新の 50 件を表示しています。検索もこの範囲が対象です。', no-match text
 * '表示中の記憶に一致するものがありません', kind badges
 * 事実/指示/出来事/タスク, read-only panel, stable order), and scenario 26
 * still owns empty-state search. Never weaken this pointer to empty-state
 * assertions.
 *
 * @module
 */
import { test } from '@playwright/test'

test.describe.serial('B. Memory and scheduled reservations', () => {
  test.fixme('Memory records search/cap banner via memory-seed fixture (blocked, design-ready) — superseded by scenarios 84/85 (fake-curated-memory)', async () => {
    // Pointer only (see module header): run scenarios 84 and 85 under
    // full/profile/ for materialization, cap banner, and search scope.
  })
})
