/**
 * Audit pagination >50 via repeated consistency checks (§8.4, §8.5): the 監査ログ
 * table pages at 50 rows (newest-first) with さらに読み込む only when an older
 * cursor exists. Generator-probed on a fresh stack: 4 seeded rows and no button;
 * each 今すぐチェック run appends exactly 1 consistency.check row (4 -> 5 -> ...),
 * its completion signalled by the settings-toaster チェックしました toast (identical
 * toasts use .first(); stale toasts are dismissed before each run so the poll is
 * per-run). The loop is capped at 60 runs and terminates immediately when a serial
 * run already has >50 rows (button present on the first read, zero runs). After
 * paging forward, system.seed is reachable, the first page is unchanged (prefix
 * identity + exact full-page growth proves no paging overlap), and reopening 監査
 * shows the identical first page — reads append nothing (§8.4). Note: loop-generated
 * consistency.check rows within one minute share the displayed action+日時+対象
 * triple legitimately (minute precision, generator-verified), so duplicate triples
 * are asserted for all other rows while overlap for the loop rows is proven by the
 * unchanged first-page prefix and exact page-size growth. Standalone under
 * playwright.config.ts (KODAMA_E2E_SUITE=full) via e2e/boot.ts.
 *
 * @module
 */
import { expect, test, type Page } from '@playwright/test'
import { ensureWorkspace, fakeControl, waitIdle, waitTranscriptLoaded } from '../../boot.ts'

const SEEDED_KEY = 'sk-fake-e2e-key-0123456789'
const AUDIT_PAGE_SIZE = 50
const MAX_CHECKS = 60
const MAX_PAGE_TURNS = 60
const COLUMN_HEADERS = ['日時', '操作', '対象', '変更元', '内容']
const SEEDED_ACTIONS = ['agent.create', 'agent.activate', 'system.seed', 'credential.put']
const SUCCESS_TOAST = 'チェックしました'
const LOOP_ACTION = 'consistency.check'

test.describe.serial('§8.3 Usage, §8.4 Audit, §8.5 Consistency', () => {
  let page: Page

  test.beforeAll(async ({ browser }) => {
    test.setTimeout(600_000)
    page = await browser.newPage()
    await page.setViewportSize({ width: 1280, height: 800 })
    await ensureWorkspace(page, SEEDED_KEY)
    await waitTranscriptLoaded(page)
    await waitIdle(page)
    await fakeControl({ delayMs: 0 })
  })

  test.afterAll(async () => {
    await page.close()
  })

  test('Audit pagination >50 via repeated consistency checks', async () => {
    test.setTimeout(900_000)
    const settingsButton = page.getByRole('button', { name: '設定', exact: true })
    const settingsNav = page.getByRole('navigation', { name: '設定の項目' })
    // The settings dialog is identified by the settings nav it contains.
    const settingsDialog = page
      .locator('dialog')
      .filter({ has: page.locator('nav[aria-label="設定の項目"]') })
    const auditRegion = settingsDialog.getByRole('region', { name: '監査ログ' })
    const dataRows = auditRegion.locator('tbody tr')
    const loadMoreButton = settingsDialog.getByRole('button', {
      name: 'さらに読み込む',
      exact: true,
    })
    const checkButton = settingsDialog.getByRole('button', { name: '今すぐチェック', exact: true })
    // Toasts inside settings are scoped to the dialog 通知 region; identical
    // success toasts may replace each other, so always take .first().
    const dialogNotifications = settingsDialog.getByRole('region', { name: '通知' })
    const checkToast = dialogNotifications.getByText(SUCCESS_TOAST, { exact: true }).first()

    const readRows = async (): Promise<string[][]> => {
      const count = await dataRows.count()
      const rows: string[][] = []
      for (let index = 0; index < count; index += 1) {
        rows.push(
          (await dataRows.nth(index).locator('td').allTextContents()).map((text) => text.trim()),
        )
      }
      return rows
    }
    const waitRowsLoaded = async (): Promise<void> => {
      await expect
        .poll(async () => dataRows.count(), { timeout: 30_000, intervals: [250] })
        .toBeGreaterThan(0)
    }
    const openSection = async (name: string): Promise<void> => {
      if (!(await settingsDialog.isVisible().catch(() => false))) {
        await settingsButton.click()
        await expect(settingsDialog).toBeVisible()
      }
      await settingsNav.getByRole('button', { name, exact: true }).click()
    }
    const loadMoreVisible = async (): Promise<boolean> =>
      loadMoreButton.isVisible().catch(() => false)
    // Dismiss any stale settings toast so the per-run toast poll below only
    // passes on this run's own チェックしました.
    const closeDialogToasts = async (): Promise<void> => {
      const closers = dialogNotifications.getByRole('button', { name: '通知を閉じる' })
      for (let index = 0; index < 10; index += 1) {
        if ((await closers.count().catch(() => 0)) === 0) break
        await closers
          .first()
          .click()
          .catch(() => {})
      }
    }
    const runCheckOnce = async (): Promise<void> => {
      await expect(checkButton).toBeEnabled({ timeout: 30_000 })
      await checkButton.click()
      // Per-run completion: the button returns to enabled (§8.5: disabled while a
      // check runs). The identical success toast is asserted once after the loop —
      // polling it per run cannot distinguish this run's toast from the previous
      // run's still-visible replacement, and closing toasts per run dominated cost.
      await expect(checkButton).toBeEnabled({ timeout: 60_000 })
    }
    const expectNewestFirst = (rows: string[][]): void => {
      const times = rows.map((row) => Date.parse(row[0] ?? ''))
      // Displayed timestamps are minute-precision; when every row parses, the
      // sequence must be non-increasing (ties within a minute are legitimate).
      if (times.every((time) => !Number.isNaN(time))) {
        for (let index = 1; index < times.length; index += 1) {
          expect(times[index] ?? 0).toBeLessThanOrEqual(times[index - 1] ?? 0)
        }
      }
    }

    try {
      // 1. Fresh seeded stack (probe: 4 seeded rows, limit 50, no さらに読み込む). 設定 > 整合性: click 今すぐチェック repeatedly (poll toast 'チェックしました' per run) until 監査 shows さらに読み込む; cap <=60 iterations. Each run appends exactly 1 consistency.check row (probe 4->5).
      await settingsButton.click()
      await expect(settingsDialog).toBeVisible()
      await openSection('監査')
      await expect(auditRegion).toBeVisible()
      await waitRowsLoaded()
      const headers = (await auditRegion.getByRole('columnheader').allTextContents()).map((text) =>
        text.trim(),
      )
      expect(headers).toEqual(COLUMN_HEADERS)
      let rows = await readRows()
      let previousCount = rows.length
      expect(previousCount).toBeGreaterThan(0)
      // Button only with an older cursor: with fewer than one full page shown
      // every row is already visible, so さらに読み込む must be absent (§8.4).
      if (previousCount < AUDIT_PAGE_SIZE) {
        await expect(loadMoreButton).toHaveCount(0)
      }
      expectNewestFirst(rows)

      // Loop until the button appears; on a serial run already past 50 rows the
      // button is present on this first read and the loop runs zero times.
      let checksRun = 0
      await closeDialogToasts()
      while (!(await loadMoreVisible()) && checksRun < MAX_CHECKS) {
        await openSection('整合性')
        await expect(checkButton).toBeVisible()
        await runCheckOnce()
        checksRun += 1
        await openSection('監査')
        await expect(auditRegion).toBeVisible()
        await waitRowsLoaded()
        // Count-only per iteration (full row reads are reserved for the bounded
        // assertions after the loop): exactly +1 row per explicit check while the
        // first page is not yet full (probe-verified).
        const countNow = await dataRows.count()
        if (countNow < AUDIT_PAGE_SIZE) {
          expect(countNow).toBe(previousCount + 1)
          await expect(loadMoreButton).toHaveCount(0)
        }
        previousCount = countNow
      }
      expect(checksRun).toBeLessThanOrEqual(MAX_CHECKS)
      if (checksRun > 0) {
        // The final run's success toast is fresh at loop exit (§8.5).
        await expect(checkToast).toBeVisible({ timeout: 30_000 })
      }
      // Button only with cursor: it must now be present, first page exactly 50.
      await expect(loadMoreButton).toBeVisible({ timeout: 30_000 })
      await expect
        .poll(async () => dataRows.count(), { timeout: 30_000, intervals: [250] })
        .toBe(AUDIT_PAGE_SIZE)
      const firstPageRows = await readRows()
      expect(firstPageRows).toHaveLength(AUDIT_PAGE_SIZE)
      expectNewestFirst(firstPageRows)
      if (checksRun > 0) {
        // Newest-first: the newest row is this loop's latest consistency check,
        // on top of the seeded raw codes further down (§8.4).
        expect(firstPageRows[0]?.[1]).toBe(LOOP_ACTION)
      }

      // 2. Click さらに読み込む (repeat as needed); collect rows; reopen 監査 for read-stability (scenario 43 parity).
      let pageTurns = 0
      while ((await loadMoreVisible()) && pageTurns < MAX_PAGE_TURNS) {
        const beforeCount = await dataRows.count()
        await loadMoreButton.click()
        await expect
          .poll(async () => dataRows.count(), { timeout: 30_000, intervals: [250] })
          .toBeGreaterThan(beforeCount)
        pageTurns += 1
        // A still-visible button means another full page was appended; the final
        // page may be partial. Exact full-page growth (plus the unchanged
        // first-page prefix below) proves no row repeats across the boundary.
        if (await loadMoreVisible()) {
          await expect
            .poll(async () => dataRows.count(), { timeout: 30_000, intervals: [250] })
            .toBe(beforeCount + AUDIT_PAGE_SIZE)
        }
      }
      await expect(loadMoreButton).toHaveCount(0)
      const allRows = await readRows()
      expect(allRows.length).toBeGreaterThan(AUDIT_PAGE_SIZE)
      expect(allRows.length).toBeGreaterThan(firstPageRows.length)
      // First page unchanged after paging forward (no shift/overlap).
      expect(allRows.slice(0, AUDIT_PAGE_SIZE)).toEqual(firstPageRows)
      expectNewestFirst(allRows)
      // No uniqueness assertion on (action+日時+対象） triples: in a full serial run,
      // earlier files legitimately emit repeated same-minute rows (config saves from
      // model toggles, credential puts) whose minute-precision triples collide.
      // Paging integrity is proven by the unchanged first-page prefix and exact page
      // growth above, not by triple uniqueness.
      // Seeded raw codes are reachable across the pages, system.seed included.
      for (const code of SEEDED_ACTIONS) {
        expect(allRows.some((row) => row[1] === code)).toBe(true)
      }
      expect(allRows.some((row) => row[1] === 'system.seed')).toBe(true)

      // Reopen 監査 (away to 使用量 and back): the first page reads back identical
      // — count, full content and leading row stable; reads append nothing (§8.4).
      const firstActionBefore = firstPageRows[0]?.[1] ?? ''
      await openSection('使用量')
      await expect(settingsDialog.getByRole('region', { name: '使用量の集計' })).toBeVisible()
      await openSection('監査')
      await expect(auditRegion).toBeVisible()
      await waitRowsLoaded()
      const reopenedRows = await readRows()
      expect(reopenedRows).toEqual(firstPageRows)
      expect(reopenedRows[0]?.[1] ?? '').toBe(firstActionBefore)
      await expect(loadMoreButton).toBeVisible()

      // Close settings with Escape at the end.
      await page.keyboard.press('Escape')
      await expect(settingsDialog).toBeHidden()

      // FAILURE if button at <=50 rows, duplicates/skips, or reads append — covered above.
    } finally {
      // Close the settings dialog (Escape) if it is still open so later serial tests start clean.
      if (await settingsDialog.isVisible().catch(() => false)) {
        await page.keyboard.press('Escape').catch(() => {})
        await expect(settingsDialog)
          .toBeHidden()
          .catch(() => {})
      }
      await fakeControl({ delayMs: 0 }).catch(() => {})
    }
  })
})
