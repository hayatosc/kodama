import { expect, test, type Page } from '@playwright/test'
import {
  ensureWorkspace,
  fakeControl,
  waitIdle,
  waitTranscriptLoaded,
} from '../../../support/boot.ts'

const COLUMN_HEADERS = ['日時', '操作', '対象', '変更元', '内容']
const SEEDED_ACTIONS = ['agent.create', 'agent.activate', 'system.seed', 'credential.put']
const SEEDED_SECRET = 'sk-fake-e2e-key-0123456789'
const AUDIT_PAGE_SIZE = 50

test.describe.serial('§8.3 Usage, §8.4 Audit, §8.5 Consistency', () => {
  let page: Page

  test.beforeAll(async ({ browser }) => {
    test.setTimeout(600_000)
    page = await browser.newPage()
    await page.setViewportSize({ width: 1280, height: 800 })
    await ensureWorkspace(page, 'sk-fake-e2e-key-0123456789')
    await waitTranscriptLoaded(page)
    await waitIdle(page)
    await fakeControl({ delayMs: 0 })
  })

  test.afterAll(async () => {
    await page.close()
  })

  test('Audit: seeded rows shape and read-stability', async () => {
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

    try {
      await settingsButton.click()
      await expect(settingsDialog).toBeVisible()
      await settingsNav.getByRole('button', { name: '監査', exact: true }).click()
      await expect(auditRegion).toBeVisible()
      await waitRowsLoaded()
      const headers = (await auditRegion.getByRole('columnheader').allTextContents()).map((text) =>
        text.trim(),
      )
      expect(headers).toEqual(COLUMN_HEADERS)
      const firstRows = await readRows()
      const firstCount = firstRows.length
      const firstAction = firstRows[0]?.[1] ?? ''
      expect(firstCount).toBeGreaterThan(0)
      expect(firstAction).not.toBe('')

      await settingsNav.getByRole('button', { name: '使用量', exact: true }).click()
      await expect(settingsDialog.getByRole('region', { name: '使用量の集計' })).toBeVisible()
      await settingsNav.getByRole('button', { name: '監査', exact: true }).click()
      await expect(auditRegion).toBeVisible()
      await waitRowsLoaded()
      const secondRows = await readRows()
      expect(secondRows.length).toBe(firstCount)
      expect(secondRows[0]?.[1] ?? '').toBe(firstAction)

      let rows = secondRows
      const missingSeeded = (): string[] =>
        SEEDED_ACTIONS.filter((code) => !rows.some((row) => row[1] === code))
      for (let pageTurn = 0; missingSeeded().length > 0 && pageTurn < 10; pageTurn += 1) {
        if (!(await loadMoreButton.isVisible().catch(() => false))) break
        const beforeCount = rows.length
        await loadMoreButton.click()
        await expect
          .poll(async () => dataRows.count(), { timeout: 30_000, intervals: [250] })
          .toBeGreaterThan(beforeCount)
        rows = await readRows()
      }
      expect(missingSeeded()).toEqual([])
      for (const origin of new Set(rows.map((row) => row[3] ?? ''))) {
        expect(['手動', 'システム']).toContain(origin)
      }

      const credentialRow = rows.find((row) => row[1] === 'credential.put')
      expect(credentialRow).toBeDefined()
      const credentialTarget = credentialRow?.[2] ?? ''
      const credentialContent = credentialRow?.[4] ?? ''
      expect(credentialTarget).toContain('openai')
      expect(credentialContent).toContain('openai')
      expect(credentialContent).toMatch(/…[0-9a-f]{8}/i)
      expect(credentialContent).not.toContain(SEEDED_SECRET)
      const regionText = (await auditRegion.textContent()) ?? ''
      expect(regionText).not.toContain(SEEDED_SECRET)
      expect(regionText).not.toContain('sk-fake')
      if (rows.length < AUDIT_PAGE_SIZE) {
        await expect(loadMoreButton).toHaveCount(0)
      }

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
