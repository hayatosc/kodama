/**
 * Settings shell (§8): opening 設定 shows the settings dialog with sections in order
 * エージェント/認証情報/MCP/使用量/監査/整合性, aria-current plus autofocus on the current
 * section, the 設定を閉じる button, and the #settings hash; Escape closes the still-mounted
 * dialog, restores the URL to /, and returns focus to the 設定 trigger (§10.8). Standalone
 * under playwright.config.ts (KODAMA_E2E_SUITE=full) via e2e/boot.ts.
 *
 * @module
 */
import { expect, test, type Page } from '@playwright/test'
import { ensureWorkspace, fakeControl, waitIdle, waitTranscriptLoaded } from '../../boot.ts'

test.describe.serial('§8 Settings dialog, agents lifecycle and §8.2 credentials', () => {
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

  test('Settings shell: sections order, aria-current, autofocus, Esc close + focus restore', async () => {
    const settingsButton = page.getByRole('button', { name: '設定', exact: true })
    const settingsNav = page.getByRole('navigation', { name: '設定の項目' })
    // The settings dialog is identified by the settings nav it contains; other dialogs
    // (hidden alertdialogs) may linger in the DOM, so visibility is asserted, not detachment.
    const settingsDialog = page
      .locator('dialog')
      .filter({ has: page.locator('nav[aria-label="設定の項目"]') })

    try {
      // 1. Fresh seeded stack, desktop. Click 設定 (footer). Inspect dialog and nav aria-label 設定の項目.
      await settingsButton.click()
      await expect(settingsDialog).toBeVisible()
      await expect(settingsNav).toBeVisible()
      await expect(settingsDialog.getByRole('button', { name: '設定を閉じる' })).toBeVisible()
      await expect
        .poll(() => new URL(page.url()).hash, { timeout: 30_000, intervals: [250] })
        .toBe('#settings')
      const navButtonTexts = (await settingsNav.getByRole('button').allTextContents()).map((text) =>
        text.trim(),
      )
      expect(navButtonTexts).toEqual([
        'エージェント',
        '認証情報',
        'MCP',
        '使用量',
        '監査',
        '整合性',
      ])
      const currentNavButton = settingsNav.getByRole('button', {
        name: 'エージェント',
        exact: true,
      })
      await expect(currentNavButton).toHaveAttribute('aria-current', 'true')
      for (const name of ['認証情報', 'MCP', '使用量', '監査', '整合性']) {
        await expect(settingsNav.getByRole('button', { name, exact: true })).not.toHaveAttribute(
          'aria-current',
          'true',
        )
      }
      // Autofocus lands on the current section button (observed on open).
      await expect(currentNavButton).toBeFocused()
      await expect
        .poll(
          async () =>
            page.evaluate(() => {
              const el = document.activeElement
              return el instanceof HTMLElement ? (el.textContent?.trim() ?? '') : ''
            }),
          { timeout: 30_000, intervals: [250] },
        )
        .toBe('エージェント')

      // 2. Press Escape. Evaluate dialog.open and document.activeElement.
      await page.keyboard.press('Escape')
      await expect(settingsDialog).toBeHidden()
      await expect(settingsDialog).toBeAttached()
      await expect
        .poll(() => new URL(page.url()).hash, { timeout: 30_000, intervals: [250] })
        .toBe('')
      expect(new URL(page.url()).pathname).toBe('/')
      const afterClose = await page.evaluate(() => {
        const dialogs = [...document.querySelectorAll('dialog')]
        const settings = dialogs.find((d) => d.querySelector('nav[aria-label="設定の項目"]'))
        const el = document.activeElement
        return {
          dialogOpen: settings?.open ?? null,
          activeAriaLabel: el instanceof HTMLElement ? el.getAttribute('aria-label') : null,
          activeText: el instanceof HTMLElement ? (el.textContent ?? '').trim() : '',
        }
      })
      // Dialog element stays mounted with open=false (§8); assert visibility above, not detachment.
      expect(afterClose.dialogOpen).toBe(false)
      // The 設定 icon button has empty text; its name comes from aria-label 設定.
      expect(afterClose.activeAriaLabel).toBe('設定')
      expect(afterClose.activeText).toBe('')
      await expect(settingsButton).toBeFocused()

      // 3. Check failure conditions: nav order differing, autofocus landing elsewhere, Escape
      // not closing, or focus lost to body after close — covered by the assertions above.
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
