import { expect, test, type Page } from '@playwright/test'
import {
  ensureWorkspace,
  fakeControl,
  namedComposerVisible,
  waitIdle,
  waitTranscriptLoaded,
} from '../../../support/boot.ts'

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
      await page.setViewportSize({ width: 390, height: 844 })
      await page.goto('/')
      await waitTranscriptLoaded(page)
      await expect
        .poll(async () => namedComposerVisible(page), { timeout: 60_000, intervals: [250] })
        .toBe(true)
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
      await expect(closeButton).toBeFocused()
      const detailsTab = sheet.getByRole('tab', { name: '詳細', exact: true })
      const memoryTab = sheet.getByRole('tab', { name: '記憶', exact: true })
      const toolsTab = sheet.getByRole('tab', { name: 'できること', exact: true })
      await expect(detailsTab).toBeVisible()
      await expect(memoryTab).toBeVisible()
      await expect(toolsTab).toBeVisible()
      await expect(detailsTab).toHaveAttribute('aria-selected', 'true')

      await memoryTab.click()
      await expect(memoryTab).toHaveAttribute('aria-selected', 'true')
      await expect(sheet.getByRole('tabpanel', { name: '記憶' })).toBeVisible()
      await expect(sheet.getByRole('searchbox', { name: '記憶を検索' })).toBeVisible()
      await detailsTab.click()
      await expect(detailsTab).toHaveAttribute('aria-selected', 'true')
      await expect(sheet.getByRole('tabpanel', { name: '詳細' })).toBeVisible()
      await page.keyboard.press('Escape')
      await expect(sheet).toBeHidden()
      await expect(headerDetailButton).toBeFocused()

      await page.setViewportSize({ width: 1280, height: 800 })
      await page.goto('/')
      await waitTranscriptLoaded(page)
      await expect(
        page.getByRole('textbox', { name: 'Kodamaにメッセージ', exact: true }),
      ).toBeVisible()
    } finally {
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
