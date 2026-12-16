/**
 * Paste, emoji/unicode and surrogate pairs survive send+echo (§6/§10.4): a payload with
 * Japanese text, a surrogate-pair emoji and a ZWJ emoji sequence pasted into the composer
 * keeps its exact value, sends with an exact pill text, and echoes in full (the marker
 * token leads the payload, well inside the fake echo's 4000-char truncation). Standalone
 * under playwright.config.ts (KODAMA_E2E_SUITE=full) via e2e/boot.ts.
 *
 * Technique: try a real clipboard paste first (grant clipboard permissions, write via
 * navigator.clipboard, Ctrl+V); if that is unavailable in headless Chromium, fall back
 * to keyboard.insertText. During generation the MCP harness denied clipboard writes
 * (NotAllowedError), so the fallback branch is the one exercised there; both branches
 * must leave the textarea value exactly equal to the payload before sending.
 *
 * @module
 */
import { expect, test, type Page } from '@playwright/test'
import {
  ensureWorkspace,
  fakeControl,
  fakeState,
  userPillCount,
  waitIdle,
  waitTranscriptLoaded,
} from '../../boot.ts'

const TOKEN = 'PASTE14TOKEN'
// 😀 is a surrogate pair; 👨‍👩‍👧‍👦 joins four emoji with ZWJ (U+200D); 🎉 is another pair.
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
      // 1. Fresh seeded stack. Grant clipboard permissions if available, write a payload
      // with Japanese text, emoji (surrogate pairs), an emoji ZWJ sequence, and a unique
      // token, then Ctrl+V into the composer; fallback to keyboard insertText if
      // clipboard paste is unavailable in headless Chromium, noting the technique.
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
        // Fallback technique: keyboard.insertText (clipboard paste unavailable here).
        await composer.fill('')
        await composer.click()
        await page.keyboard.insertText(PAYLOAD)
      }
      await expect(composer).toHaveValue(PAYLOAD)

      // 2. Send with Enter, waitIdle, compare pill text and transcript echo.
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

    // 3. Check failure conditions: paste inserting nothing/different text, pill text
    // differing from the payload, or the echo token going missing — covered above.
  })
})
