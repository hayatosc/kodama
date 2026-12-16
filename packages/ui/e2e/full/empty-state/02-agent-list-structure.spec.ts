/**
 * Agent list desktop structure (§4): the main Kodama row, the システム section with the
 * Memory agent row, the absent empty エージェント section, the footer operator/設定
 * button, and aria-current moving with the open conversation. Standalone under
 * playwright.config.ts (KODAMA_E2E_SUITE=full) via e2e/boot.ts.
 *
 * @module
 */
import { expect, test, type Page } from '@playwright/test'
import { ensureWorkspace, fakeControl, waitIdle, waitTranscriptLoaded } from '../../boot.ts'

test.describe.serial('§3 Empty state and §4 Agent list', () => {
  let page: Page
  const pageErrors: string[] = []

  test.beforeAll(async ({ browser }) => {
    test.setTimeout(600_000)
    page = await browser.newPage()
    page.on('pageerror', (error) => {
      pageErrors.push(String(error))
    })
    await page.setViewportSize({ width: 1280, height: 800 })
    await ensureWorkspace(page, 'sk-fake-e2e-key-0123456789')
    await waitTranscriptLoaded(page)
    await waitIdle(page)
    await fakeControl({ delayMs: 0 })
  })

  test.afterAll(async () => {
    await page.close()
  })

  test('Agent list desktop structure, sections and aria-current', async () => {
    const nav = page.getByRole('navigation', { name: 'エージェント' })
    const kodamaRow = nav.getByRole('button', { name: /^メイン Kodama/ })
    const memoryRow = nav.getByRole('button', { name: /Memory agent/ })
    const main = page.getByRole('main')

    try {
      // 1. Fresh seeded stack at 1280px. Wait for named composer and transcript loaded. Inspect nav with aria-label エージェント.
      await expect(page.getByLabel(/にメッセージ/)).toBeVisible()
      await expect(kodamaRow).toBeVisible()
      await expect(kodamaRow).toContainText('稼働中')
      // aria-current is asserted via getAttribute; the accessibility snapshot does not annotate it.
      await expect.poll(async () => kodamaRow.getAttribute('aria-current')).toBe('true')
      await expect(memoryRow).toBeVisible()
      await expect(memoryRow.getAttribute('aria-current')).resolves.toBeNull()
      await expect(nav.getByRole('heading', { name: 'システム' })).toBeVisible()
      // The エージェント section is absent while only the main working agent exists.
      await expect(nav.getByRole('heading', { name: 'エージェント' })).toHaveCount(0)
      await expect(nav.getByText('dev', { exact: true })).toBeVisible()
      await expect(nav.getByRole('button', { name: '設定' })).toBeVisible()

      // 2. Click the Memory agent row, then click back to Kodama. Re-check aria-current moves.
      await memoryRow.click()
      await expect(main).toHaveAttribute('aria-label', 'Memory agent との会話')
      await expect.poll(async () => memoryRow.getAttribute('aria-current')).toBe('true')
      await expect.poll(async () => kodamaRow.getAttribute('aria-current')).toBeNull()
      await kodamaRow.click()
      await expect(main).toHaveAttribute('aria-label', 'Kodama との会話')
      await expect.poll(async () => kodamaRow.getAttribute('aria-current')).toBe('true')
      await expect.poll(async () => memoryRow.getAttribute('aria-current')).toBeNull()
      await waitTranscriptLoaded(page)

      // 3. Check failure conditions: aria-current stays on Kodama while the Memory agent
      // conversation is open (desktop), or an empty エージェント section heading is rendered
      // — covered by the aria-current transfer and heading-absence assertions above.
      expect(pageErrors).toEqual([])
    } finally {
      // Restore the Kodama (main) conversation so later tests in a shared full run start there.
      await kodamaRow.click().catch(() => {})
      await fakeControl({ delayMs: 0 }).catch(() => {})
    }
  })
})
