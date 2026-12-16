/**
 * Focus wrap: phone sheet (modal) vs combobox popover (non-modal) (§2/§7/§10.8,
 * divergences D13c/D13d). Part A: the phone 詳細 bottom sheet is modal — plan probe
 * cycle 閉じる -> 詳細 tab -> pickers -> GPT-6 Luna -> BODY -> 閉じる, with the BODY
 * transient at the wrap recorded as D13c (never asserted as ideal, never a failure by
 * itself); only never-background (header 戻る/詳細， list, composer behind the sheet)
 * plus eventual wrap into the sheet, and Escape closing with focus back on the header
 * 詳細 button, are asserted (scenario 46 parity). Part B: the model combobox popover is
 * NOT modal/trapped (D13d: Tab from モデルを検索 -> BODY -> background, closes on blur) —
 * NO trap claim is ever asserted for comboboxes; only Escape closing the popover and
 * returning focus to the モデル button is asserted (scenario 24 parity). Generator note:
 * the MCP browser viewport is fixed-width, so the phone part reuses the scenario 46-proven
 * sheet locators and the plan-probed D13c cycle; the combobox part was probed in-session
 * (Tab from search landed on BODY, popover still open; Esc from search closed it and
 * restored focus to the モデル button). Standalone under playwright.config.ts (KODAMA_E2E_SUITE=full) via
 * e2e/boot.ts.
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

  test('Focus wrap: phone sheet (modal) vs combobox popover (non-modal)', async () => {
    interface ActiveInfo {
      tag: string
      label: string
      isBody: boolean
      inSheet: boolean
    }
    // Record tag + aria-label/text of document.activeElement after each Tab. BODY is
    // normalised to the label 'BODY' (its textContent is the whole page). Sheet
    // containment is resolved against the live Kodama の詳細 dialog element.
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
      // 1. Part A phone: fresh stack 390x844, open 詳細 sheet ('Kodama の詳細', initial focus 閉じる), Tab recording labels, Escape. Restore 1280x800 finally.
      await page.setViewportSize({ width: 390, height: 844 })
      await page.goto('/')
      await waitTranscriptLoaded(page)
      await expect
        .poll(async () => namedComposerVisible(page), { timeout: 60_000, intervals: [250] })
        .toBe(true)
      // Locators are created after the resize: desktop refs do not carry over (§9.3).
      // The header button is scoped to the conversation header; the sheet is modal (§2).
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
      // Initial focus is the in-sheet 閉じる button when the sheet opens (§2/§10.8, scenario 46).
      await expect(sheetClose).toBeFocused()
      const initialInfo = await activeInfo()
      expect(initialInfo.inSheet).toBe(true)
      expect(initialInfo.label).toBe('閉じる')
      const sheetRecords: ActiveInfo[] = []
      // D13 fixed: the sheet traps Tab explicitly — every stop is inside the sheet
      // (no BODY dead stop at the wrap), never header 戻る/詳細， the list, or the
      // composer behind the sheet.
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
      // Escape closes the sheet and returns focus to the header 詳細 button (scenario 46 parity).
      await page.keyboard.press('Escape')
      await expect(sheet).toBeHidden()
      await expect(headerDetailButton).toBeFocused()
      // Restore the desktop viewport for Part B (also restored in finally).
      await page.setViewportSize({ width: 1280, height: 800 })
      await page.goto('/')
      await waitTranscriptLoaded(page)
      await waitIdle(page)

      // 2. Part B combobox: desktop 詳細 tab, open モデル picker (search モデルを検索 focused), Tab once recording; reopen, Escape from search box.
      const panel = page.getByRole('complementary', { name: 'エージェントの詳細' })
      const detailsTab = panel
        .getByRole('tablist', { name: '表示する内容' })
        .getByRole('tab', { name: '詳細' })
      const modelButton = panel.getByRole('button', { name: /^モデル / })
      const modelSearch = page.getByRole('combobox', { name: 'モデルを検索' })
      await expect(panel).toBeVisible()
      await detailsTab.click()
      await expect(detailsTab).toHaveAttribute('aria-selected', 'true')
      // Picker buttons are transiently disabled right after load (D10); poll enabled first.
      await expect(modelButton).toBeEnabled({ timeout: 30_000 })
      await modelButton.click()
      await expect(modelSearch).toBeVisible({ timeout: 30_000 })
      await expect(modelSearch).toHaveAttribute('aria-expanded', 'true')
      await expect(modelSearch).toBeFocused()
      // Tab once and RECORD only: the combobox popover is non-modal and NOT trapped
      // (D13d: Tab -> BODY -> background workspace controls, closes on blur). No trap
      // claim is asserted for comboboxes ever — this stop may be BODY or a background
      // control and neither is a failure here.
      await page.keyboard.press('Tab')
      const comboboxTabInfo = await activeInfo()
      expect(comboboxTabInfo.tag).not.toBe('')
      void comboboxTabInfo
      // Reopen/refocus the search for the Escape check: refocus it if the popover is
      // still open (generator probe: it stayed open after Tab to BODY), otherwise
      // reopen it from the モデル button.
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
      // Assert ONLY: Escape from the search box closes the popover and focus returns
      // to the モデル button (scenario 24 parity).
      await page.keyboard.press('Escape')
      await expect(modelSearch).toBeHidden()
      await expect(modelButton).toBeFocused()
      await expect(modelButton).toBeVisible()
      await expect(modelButton).toBeEnabled()

      // 3. Check failure conditions: sheet Tab reaching background controls, or combobox Esc restore failing — covered above. BODY transient in the sheet = D13c record, not failure; combobox non-trapping = D13d, never a trap claim.
    } finally {
      // Close any open surface (Escape only), then always restore 1280x800 and '/' (§9.3).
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
