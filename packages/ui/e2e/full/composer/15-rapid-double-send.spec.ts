/**
 * Rapid double-send (§6/§9): pressing Enter twice in immediate succession, and
 * double-clicking 送信, each admit exactly one message — one pill and one completed
 * fake-provider call per gesture. Standalone under playwright.config.ts (KODAMA_E2E_SUITE=full) via
 * e2e/boot.ts.
 *
 * @module
 */
import { expect, test, type Page } from '@playwright/test'
import {
  ensureWorkspace,
  fakeControl,
  fakeState,
  isRunning,
  userPillCount,
  waitIdle,
  waitTranscriptLoaded,
} from '../../boot.ts'

const TOKEN_A = 'RAPID15A'
const TOKEN_B = 'RAPID15B'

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

  test('Rapid double-send (Enter twice, double-click 送信) admits once', async () => {
    const composer = page.getByLabel(/にメッセージ/)
    const sendButton = page.getByRole('button', { name: '送信' })
    try {
      // 1. Fresh seeded stack, delayMs 4000. Fill a unique token, press Enter twice in immediate succession (no wait between), poll isRunning, then waitIdle after resetting delay.
      const callsBeforeA = (await fakeState()).calls.length
      await fakeControl({ delayMs: 4000 })
      await composer.click()
      await composer.fill(TOKEN_A)
      await page.keyboard.press('Enter')
      await page.keyboard.press('Enter')
      await expect
        .poll(async () => isRunning(page), { timeout: 30_000, intervals: [250] })
        .toBe(true)
      await fakeControl({ delayMs: 0 })
      await waitIdle(page)
      expect(await userPillCount(page, TOKEN_A)).toBe(1)
      await expect(
        page.locator('[data-slot="transcript"]').getByText(new RegExp('fake-answer\\[' + TOKEN_A)),
      ).toHaveCount(1)
      const newCallsA = (await fakeState()).calls
        .slice(callsBeforeA)
        .filter((c) => c.lastUserText === TOKEN_A)
      expect(newCallsA).toHaveLength(1)
      expect(newCallsA[0]?.status).toBe('completed')
      expect(await userPillCount(page, TOKEN_B)).toBe(0)

      // 2. Repeat with a second unique token using double-click on 送信.
      const callsBeforeB = (await fakeState()).calls.length
      await fakeControl({ delayMs: 4000 })
      await composer.fill(TOKEN_B)
      await expect(sendButton).toBeEnabled()
      await sendButton.dblclick()
      await expect
        .poll(async () => isRunning(page), { timeout: 30_000, intervals: [250] })
        .toBe(true)
      await fakeControl({ delayMs: 0 })
      await waitIdle(page)
      expect(await userPillCount(page, TOKEN_B)).toBe(1)
      await expect(
        page.locator('[data-slot="transcript"]').getByText(new RegExp('fake-answer\\[' + TOKEN_B)),
      ).toHaveCount(1)
      const newCallsB = (await fakeState()).calls
        .slice(callsBeforeB)
        .filter((c) => c.lastUserText === TOKEN_B)
      expect(newCallsB).toHaveLength(1)
      expect(newCallsB[0]?.status).toBe('completed')
      expect(await userPillCount(page, TOKEN_A)).toBe(1)
    } finally {
      await fakeControl({ delayMs: 0 })
      await waitIdle(page).catch(() => {})
    }

    // 3. Check failure conditions: duplicate pill, duplicate completed fake call for the same send gesture, or the run wedging (isRunning never false) — covered by the steps above.
  })
})
