import { expect, test, type Page } from '@playwright/test'
import {
  ensureWorkspace,
  fakeControl,
  waitIdle,
  waitTranscriptLoaded,
} from '../../../support/boot.ts'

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
    const settingsDialog = page
      .locator('dialog')
      .filter({ has: page.locator('nav[aria-label="設定の項目"]') })
    const usageRegion = page.getByRole('region', { name: '使用量の集計' })

    try {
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
      await page.goBack()
      await expect
        .poll(() => new URL(page.url()).hash, { timeout: 30_000, intervals: [250] })
        .toBe('')
      expect(new URL(page.url()).pathname).toBe('/')
      await expect(settingsDialog).toBeHidden()
      await page.goForward()
      await expect
        .poll(() => new URL(page.url()).hash, { timeout: 30_000, intervals: [250] })
        .toBe('#settings/usage')
      await expect(settingsDialog).toBeVisible()
      await expect(usageRegion).toBeVisible()

      await page.goto('/#settings/bogus')
      await expect(settingsDialog).toBeVisible()
      await expect(page.getByRole('region', { name: 'エージェント一覧' })).toBeVisible()
      await waitTranscriptLoaded(page)
      expect(pageErrors).toEqual([])
      await expect(page.getByText('エージェントに接続できません')).toHaveCount(0)
      await page.goto('/')
      await waitTranscriptLoaded(page)
      await expect
        .poll(() => new URL(page.url()).hash, { timeout: 30_000, intervals: [250] })
        .toBe('')
      await expect(
        page.getByRole('textbox', { name: 'Kodamaにメッセージ', exact: true }),
      ).toBeVisible()
      expect(pageErrors).toEqual([])
    } finally {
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
