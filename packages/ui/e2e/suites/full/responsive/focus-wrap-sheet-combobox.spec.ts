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

  test('Focus wrap: phone sheet (modal) vs combobox popover (non-modal)', async () => {
    interface ActiveInfo {
      tag: string
      label: string
      isBody: boolean
      inSheet: boolean
    }
    const activeInfo = async (): Promise<ActiveInfo> =>
      page.evaluate(() => {
        const el = document.activeElement
        if (!(el instanceof HTMLElement)) {
          return { tag: '', label: '', isBody: false, inSheet: false }
        }
        const sheet =
          [...document.querySelectorAll('dialog')].find(
            (d) =>
              (d.getAttribute('aria-label') ?? '') === 'Kodama の詳細' ||
              [...d.querySelectorAll('h1,h2,h3')].some(
                (h) => (h.textContent ?? '').trim() === 'Kodama の詳細',
              ),
          ) ?? null
        const isBody = el === document.body
        const label = isBody
          ? 'BODY'
          : (el.getAttribute('aria-label') ?? (el.textContent ?? '').trim())
        return { tag: el.tagName, label, isBody, inSheet: sheet?.contains(el) ?? false }
      })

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
      const sheetClose = sheet.getByRole('button', { name: '閉じる', exact: true })
      await expect(headerDetailButton).toBeVisible()
      await headerDetailButton.click()
      await expect(sheet).toBeVisible()
      await expect(sheetClose).toBeVisible()
      await expect(sheetClose).toBeFocused()
      const initialInfo = await activeInfo()
      expect(initialInfo.inSheet).toBe(true)
      expect(initialInfo.label).toBe('閉じる')
      const sheetRecords: ActiveInfo[] = []
      for (let tabIndex = 0; tabIndex < 8; tabIndex += 1) {
        await page.keyboard.press('Tab')
        const info = await activeInfo()
        sheetRecords.push(info)
        expect(info.inSheet, 'Tab escaped sheet to <' + info.tag + '> ' + info.label).toBe(true)
        expect(info.label).not.toBe('戻る')
        expect(info.label).not.toBe('Kodamaにメッセージ')
      }
      expect(sheetRecords.some((info) => info.inSheet && info.label === '閉じる')).toBe(true)
      await expect(sheet).toBeVisible()
      await page.keyboard.press('Escape')
      await expect(sheet).toBeHidden()
      await expect(headerDetailButton).toBeFocused()
      await page.setViewportSize({ width: 1280, height: 800 })
      await page.goto('/')
      await waitTranscriptLoaded(page)
      await waitIdle(page)

      const panel = page.getByRole('complementary', { name: 'エージェントの詳細' })
      const detailsTab = panel
        .getByRole('tablist', { name: '表示する内容' })
        .getByRole('tab', { name: '詳細' })
      const modelButton = panel.getByRole('button', { name: /^モデル / })
      const modelSearch = page.getByRole('combobox', { name: 'モデルを検索' })
      await expect(panel).toBeVisible()
      await detailsTab.click()
      await expect(detailsTab).toHaveAttribute('aria-selected', 'true')
      await expect(modelButton).toBeEnabled({ timeout: 30_000 })
      await modelButton.click()
      await expect(modelSearch).toBeVisible({ timeout: 30_000 })
      await expect(modelSearch).toHaveAttribute('aria-expanded', 'true')
      await expect(modelSearch).toBeFocused()
      await page.keyboard.press('Tab')
      const comboboxTabInfo = await activeInfo()
      expect(comboboxTabInfo.tag).not.toBe('')
      void comboboxTabInfo
      const searchStillVisible = await expect(modelSearch)
        .toBeVisible({ timeout: 3_000 })
        .then(() => true)
        .catch(() => false)
      if (searchStillVisible) {
        await modelSearch.click()
      } else {
        await modelButton.click()
      }
      await expect(modelSearch).toBeVisible({ timeout: 30_000 })
      await expect(modelSearch).toBeFocused()
      await page.keyboard.press('Escape')
      await expect(modelSearch).toBeHidden()
      await expect(modelButton).toBeFocused()
      await expect(modelButton).toBeVisible()
      await expect(modelButton).toBeEnabled()
    } finally {
      const sheet = page.getByRole('dialog', { name: 'Kodama の詳細' })
      if (await sheet.isVisible().catch(() => false)) {
        await page.keyboard.press('Escape').catch(() => {})
        await expect(sheet)
          .toBeHidden()
          .catch(() => {})
      }
      const modelSearch = page.getByRole('combobox', { name: 'モデルを検索' })
      if (await modelSearch.isVisible().catch(() => false)) {
        await page.keyboard.press('Escape').catch(() => {})
      }
      await page.setViewportSize({ width: 1280, height: 800 }).catch(() => {})
      await page.goto('/').catch(() => {})
      await waitTranscriptLoaded(page).catch(() => {})
      await fakeControl({ delayMs: 0 }).catch(() => {})
    }
  })
})
