import { expect, test, type Page } from '@playwright/test'
import {
  ensureWorkspace,
  fakeControl,
  waitIdle,
  waitTranscriptLoaded,
} from '../../../support/boot.ts'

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
      await expect(checkButton).toBeEnabled({ timeout: 60_000 })
    }
    const expectNewestFirst = (rows: string[][]): void => {
      const times = rows.map((row) => Date.parse(row[0] ?? ''))
      if (times.every((time) => !Number.isNaN(time))) {
        for (let index = 1; index < times.length; index += 1) {
          expect(times[index] ?? 0).toBeLessThanOrEqual(times[index - 1] ?? 0)
        }
      }
    }

    try {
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
      if (previousCount < AUDIT_PAGE_SIZE) {
        await expect(loadMoreButton).toHaveCount(0)
      }
      expectNewestFirst(rows)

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
        const countNow = await dataRows.count()
        if (countNow < AUDIT_PAGE_SIZE) {
          expect(countNow).toBe(previousCount + 1)
          await expect(loadMoreButton).toHaveCount(0)
        }
        previousCount = countNow
      }
      expect(checksRun).toBeLessThanOrEqual(MAX_CHECKS)
      if (checksRun > 0) {
        await expect(checkToast).toBeVisible({ timeout: 30_000 })
      }
      await expect(loadMoreButton).toBeVisible({ timeout: 30_000 })
      await expect
        .poll(async () => dataRows.count(), { timeout: 30_000, intervals: [250] })
        .toBe(AUDIT_PAGE_SIZE)
      const firstPageRows = await readRows()
      expect(firstPageRows).toHaveLength(AUDIT_PAGE_SIZE)
      expectNewestFirst(firstPageRows)
      if (checksRun > 0) {
        expect(firstPageRows[0]?.[1]).toBe(LOOP_ACTION)
      }

      let pageTurns = 0
      while ((await loadMoreVisible()) && pageTurns < MAX_PAGE_TURNS) {
        const beforeCount = await dataRows.count()
        await loadMoreButton.click()
        await expect
          .poll(async () => dataRows.count(), { timeout: 30_000, intervals: [250] })
          .toBeGreaterThan(beforeCount)
        pageTurns += 1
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
      expect(allRows.slice(0, AUDIT_PAGE_SIZE)).toEqual(firstPageRows)
      expectNewestFirst(allRows)
      for (const code of SEEDED_ACTIONS) {
        expect(allRows.some((row) => row[1] === code)).toBe(true)
      }
      expect(allRows.some((row) => row[1] === 'system.seed')).toBe(true)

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

      await page.keyboard.press('Escape')
      await expect(settingsDialog).toBeHidden()
    } finally {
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
