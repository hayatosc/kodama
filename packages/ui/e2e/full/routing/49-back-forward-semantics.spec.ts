/**
 * Back/Forward semantics (§8): entering settings in-app (clicking 設定, then the 使用量 nav)
 * and pressing Back closes the dialog to /, while Forward restores #settings/usage with the
 * dialog open — the hash routing uses replace-style semantics, entered via clicks not a
 * hash-only goto (§9.3 divergence D11). The unknown-hash probe (/#settings/bogus) is
 * exploratory: only §10 invariants are asserted (no pageerror, no connection-error screen,
 * workspace recoverable via goto /) and never which section shows (SPEC §12 S13 divergence
 * D2). Standalone under playwright.config.ts (KODAMA_E2E_SUITE=full) via e2e/boot.ts.
 *
 * @module
 */
import { expect, test, type Page } from '@playwright/test'
import { ensureWorkspace, fakeControl, waitIdle, waitTranscriptLoaded } from '../../boot.ts'

test.describe.serial('§8 Hash routing, §9 recovery/contracts, keyboard journeys', () => {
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

  test('Back/Forward semantics in-app; unknown hash exploratory', async () => {
    const settingsButton = page.getByRole('button', { name: '設定', exact: true })
    const settingsNav = page.getByRole('navigation', { name: '設定の項目' })
    // The settings dialog is identified by the settings nav it contains; other dialogs
    // (hidden alertdialogs) may linger in the DOM, so visibility is asserted, not detachment.
    const settingsDialog = page
      .locator('dialog')
      .filter({ has: page.locator('nav[aria-label="設定の項目"]') })
    const usageRegion = page.getByRole('region', { name: '使用量の集計' })

    try {
      // 1. Fresh seeded stack at /. Enter settings in-app (click 設定）, then click 使用量 nav. Use history back, then forward (page.goBack/goForward).
      await page.goto('/')
      await waitTranscriptLoaded(page)
      await settingsButton.click()
      await expect(settingsDialog).toBeVisible()
      await expect
        .poll(() => new URL(page.url()).hash, { timeout: 30_000, intervals: [250] })
        .toBe('#settings')
      await settingsNav.getByRole('button', { name: '使用量', exact: true }).click()
      await expect(settingsDialog).toBeVisible()
      await expect(usageRegion).toBeVisible()
      await expect
        .poll(() => new URL(page.url()).hash, { timeout: 30_000, intervals: [250] })
        .toBe('#settings/usage')
      // Back closes the dialog to / (replace-style hash semantics, §8).
      await page.goBack()
      await expect
        .poll(() => new URL(page.url()).hash, { timeout: 30_000, intervals: [250] })
        .toBe('')
      expect(new URL(page.url()).pathname).toBe('/')
      await expect(settingsDialog).toBeHidden()
      // Forward restores #settings/usage with the dialog open on the same section.
      await page.goForward()
      await expect
        .poll(() => new URL(page.url()).hash, { timeout: 30_000, intervals: [250] })
        .toBe('#settings/usage')
      await expect(settingsDialog).toBeVisible()
      await expect(usageRegion).toBeVisible()

      // 2. Unknown section: falls back to the first section (agents) instead of a
      // section-less dialog (D2 fixed); invariants hold throughout.
      await page.goto('/#settings/bogus')
      await expect(settingsDialog).toBeVisible()
      await expect(page.getByRole('region', { name: 'エージェント一覧' })).toBeVisible()
      await waitTranscriptLoaded(page)
      expect(pageErrors).toEqual([])
      await expect(page.getByText('エージェントに接続できません')).toHaveCount(0)
      // The workspace stays recoverable by a plain goto /.
      await page.goto('/')
      await waitTranscriptLoaded(page)
      await expect
        .poll(() => new URL(page.url()).hash, { timeout: 30_000, intervals: [250] })
        .toBe('')
      await expect(
        page.getByRole('textbox', { name: 'Kodamaにメッセージ', exact: true }),
      ).toBeVisible()
      expect(pageErrors).toEqual([])

      // 3. Check failure conditions: in-app Back not closing, Forward not restoring the same
      // section, or the unknown-hash probe losing the workspace unrecoverably — covered by
      // the assertions above.
    } finally {
      // Close settings (Escape) if still open so later serial tests start clean.
      if (await settingsDialog.isVisible().catch(() => false)) {
        await page.keyboard.press('Escape').catch(() => {})
        await expect(settingsDialog)
          .toBeHidden()
          .catch(() => {})
      }
      await page.goto('/').catch(() => {})
      await fakeControl({ delayMs: 0 }).catch(() => {})
    }
  })
})
