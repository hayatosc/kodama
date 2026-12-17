import { expect, test, type Page } from '@playwright/test'
import {
  ensureWorkspace,
  fakeControl,
  waitIdle,
  waitTranscriptLoaded,
} from '../../../support/boot.ts'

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
    const settingsDialog = page
      .locator('dialog')
      .filter({ has: page.locator('nav[aria-label="設定の項目"]') })

    try {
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
      expect(navButtonTexts).toEqual(['エージェント', '認証情報', '使用量', '監査', '整合性'])
      const currentNavButton = settingsNav.getByRole('button', {
        name: 'エージェント',
        exact: true,
      })
      await expect(currentNavButton).toHaveAttribute('aria-current', 'true')
      for (const name of ['認証情報', '使用量', '監査', '整合性']) {
        await expect(settingsNav.getByRole('button', { name, exact: true })).not.toHaveAttribute(
          'aria-current',
          'true',
        )
      }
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
      expect(afterClose.dialogOpen).toBe(false)
      expect(afterClose.activeAriaLabel).toBe('設定')
      expect(afterClose.activeText).toBe('')
      await expect(settingsButton).toBeFocused()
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
