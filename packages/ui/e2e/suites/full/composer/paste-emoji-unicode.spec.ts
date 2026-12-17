import { expect, test, type Page } from '@playwright/test'
import {
  ensureWorkspace,
  fakeControl,
  fakeState,
  userPillCount,
  waitIdle,
  waitTranscriptLoaded,
} from '../../../support/boot.ts'

const TOKEN = 'PASTE14TOKEN'
const PAYLOAD =
  TOKEN +
  ' こんにちは世界 \u{1F600} ' +
  '\u{1F468}\u200D\u{1F469}\u200D\u{1F467}\u200D\u{1F466} \u{1F389} 日本語テスト'

test.describe.serial('§6 Composer and sending (§9 contracts)', () => {
  let page: Page

  test.beforeAll(async ({ browser }) => {
    test.setTimeout(600_000)
    page = await browser.newPage()
    await ensureWorkspace(page, 'sk-fake-e2e-key-0123456789')
    await waitTranscriptLoaded(page)
    await waitIdle(page)
    await fakeControl({ delayMs: 0 })
  })

  test.afterAll(async () => {
    await page.close()
  })

  test('Paste, emoji/unicode and surrogate pairs survive send+echo', async () => {
    const composer = page.getByLabel(/にメッセージ/)
    try {
      const callsBefore = (await fakeState()).calls.length
      let pasted = false
      try {
        await page.context().grantPermissions(['clipboard-read', 'clipboard-write'])
        await composer.click()
        await page.evaluate((text: string) => navigator.clipboard.writeText(text), PAYLOAD)
        await page.keyboard.press('Control+V')
        await expect
          .poll(async () => composer.inputValue(), { timeout: 3_000, intervals: [250] })
          .toBe(PAYLOAD)
        pasted = true
      } catch {
        pasted = false
      }
      if (!pasted) {
        await composer.fill('')
        await composer.click()
        await page.keyboard.insertText(PAYLOAD)
      }
      await expect(composer).toHaveValue(PAYLOAD)

      await composer.press('Enter')
      await expect
        .poll(async () => userPillCount(page, TOKEN), { timeout: 30_000, intervals: [250] })
        .toBe(1)
      await waitIdle(page)
      expect(await userPillCount(page, TOKEN)).toBe(1)
      const pill = page.locator('[data-role="user"]').filter({ hasText: TOKEN })
      await expect(pill).toHaveCount(1)
      expect(await pill.textContent()).toBe('あなた:' + PAYLOAD)
      await expect(
        page.locator('[data-slot="transcript"]').getByText('fake-answer[' + PAYLOAD + ']', {
          exact: false,
        }),
      ).toHaveCount(1)
      await expect(composer).toHaveValue('')
      const newCalls = (await fakeState()).calls.slice(callsBefore)
      const payloadCalls = newCalls.filter((c) => c.lastUserText === PAYLOAD)
      expect(payloadCalls).toHaveLength(1)
      expect(payloadCalls[0]?.status).toBe('completed')
    } finally {
      await fakeControl({ delayMs: 0 })
      await waitIdle(page).catch(() => {})
    }
  })
})
