/**
 * Phone 詳細 bottom sheet (§2/§7): the header 詳細 button opens the Kodama の詳細 dialog
 * sheet on a 390px viewport, the 閉じる button takes initial focus, and the 詳細/記憶/できること
 * tabs switch panels inside the sheet; Escape closes the sheet and returns focus to the
 * header 詳細 button (§10.8). The header button and the in-sheet 詳細 tab share the name
 * 詳細, so every locator is scoped (header button vs role tab inside the dialog). Standalone
 * under playwright.config.ts (KODAMA_E2E_SUITE=full) via e2e/boot.ts.
 *
 * @module
 */
import { expect, test, type Page } from '@playwright/test'
import {
  ensureWorkspace,
  fakeControl,
  namedComposerVisible,
  waitIdle,
  waitTranscriptLoaded,
} from '../../boot.ts'

test.describe.serial('§2 Responsive layout (phone/tablet)', () => {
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

  test('Phone 詳細 bottom sheet: open, tabs, Esc close + focus return', async () => {
    try {
      // 1. Fresh seeded stack at 390x844, conversation open. Click 詳細 in the header.
      await page.setViewportSize({ width: 390, height: 844 })
      await page.goto('/')
      await waitTranscriptLoaded(page)
      await expect
        .poll(async () => namedComposerVisible(page), { timeout: 60_000, intervals: [250] })
        .toBe(true)
      // Locators are created after the resize: refs from the desktop layout do not carry over (§9.3).
      // The header button is scoped to the conversation header; the in-sheet 詳細 is a tab.
      const conversation = page.getByRole('main', { name: 'Kodama との会話' })
      const headerDetailButton = conversation
        .locator('header')
        .getByRole('button', { name: '詳細', exact: true })
      const sheet = page.getByRole('dialog', { name: 'Kodama の詳細' })
      await expect(headerDetailButton).toBeVisible()
      await headerDetailButton.click()
      await expect(sheet).toBeVisible()
      const closeButton = sheet.getByRole('button', { name: '閉じる', exact: true })
      await expect(closeButton).toBeVisible()
      // The close button receives initial focus when the sheet opens (§2/§10.8).
      await expect(closeButton).toBeFocused()
      const detailsTab = sheet.getByRole('tab', { name: '詳細', exact: true })
      const memoryTab = sheet.getByRole('tab', { name: '記憶', exact: true })
      const toolsTab = sheet.getByRole('tab', { name: 'できること', exact: true })
      await expect(detailsTab).toBeVisible()
      await expect(memoryTab).toBeVisible()
      await expect(toolsTab).toBeVisible()
      await expect(detailsTab).toHaveAttribute('aria-selected', 'true')

      // 2. Switch to 記憶 tab inside the sheet, then back to 詳細. Press Escape.
      await memoryTab.click()
      await expect(memoryTab).toHaveAttribute('aria-selected', 'true')
      await expect(sheet.getByRole('tabpanel', { name: '記憶' })).toBeVisible()
      await expect(sheet.getByRole('searchbox', { name: '記憶を検索' })).toBeVisible()
      // No empty-memory-text assertion: remember jobs from earlier serial files (65)
      // may materialize by the time this runs; emptiness is owned by scenario 26.
      await detailsTab.click()
      await expect(detailsTab).toHaveAttribute('aria-selected', 'true')
      await expect(sheet.getByRole('tabpanel', { name: '詳細' })).toBeVisible()
      // No empty-reservations assertion: scenario 67 (alphabetically earlier) leaves a
      // reservation row behind; emptiness is owned by scenario 23.
      await page.keyboard.press('Escape')
      await expect(sheet).toBeHidden()
      // Focus returns to the header 詳細 button that opened the sheet (§10.8).
      await expect(headerDetailButton).toBeFocused()

      // 3. Restore 1280x800 in finally — repeated here to assert no §10 invariant breaks across resize.
      await page.setViewportSize({ width: 1280, height: 800 })
      await page.goto('/')
      await waitTranscriptLoaded(page)
      await expect(
        page.getByRole('textbox', { name: 'Kodamaにメッセージ', exact: true }),
      ).toBeVisible()

      // 4. Check failure conditions: sheet label differing, Esc not closing, or focus lost after
      // close — covered by the assertions above.
    } finally {
      // Close the sheet if it is still open, then always restore the desktop viewport and '/' (§9.3).
      const sheet = page.getByRole('dialog', { name: 'Kodama の詳細' })
      if (await sheet.isVisible().catch(() => false)) {
        await page.keyboard.press('Escape').catch(() => {})
        await expect(sheet)
          .toBeHidden()
          .catch(() => {})
      }
      await page.setViewportSize({ width: 1280, height: 800 }).catch(() => {})
      await page.goto('/').catch(() => {})
      await waitTranscriptLoaded(page).catch(() => {})
      await fakeControl({ delayMs: 0 }).catch(() => {})
    }
  })
})
