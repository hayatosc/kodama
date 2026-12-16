/**
 * Composer keyboard handling (§6): Shift+Enter inserts a newline without sending, Enter
 * sends the two-line message exactly once, and idle+empty Tab moves focus out of the
 * textarea normally (queue hijack applies only while running with text). Standalone under
 * playwright.config.ts (KODAMA_E2E_SUITE=full) via e2e/boot.ts.
 *
 * @module
 */
import { expect, test, type Page } from '@playwright/test'
import {
  ensureWorkspace,
  fakeControl,
  userPillCount,
  waitIdle,
  waitTranscriptLoaded,
} from '../../boot.ts'

const LINE1 = 'FIRST11LINE'
const TOKEN = 'SECOND11TOKEN'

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

  test('Shift+Enter newline, Enter send, idle Tab moves focus', async () => {
    const composer = page.getByLabel(/にメッセージ/)

    // 1. Fresh seeded stack. Focus composer, type line1, press Shift+Enter, type a unique token on line 2. Assert textarea value contains a newline and no pill exists yet.
    await composer.click()
    await composer.pressSequentially(LINE1)
    await page.keyboard.press('Shift+Enter')
    await composer.pressSequentially(TOKEN)
    await expect(composer).toHaveValue(LINE1 + '\n' + TOKEN)
    // Token-scoped only: other full-suite files share this stack's history in a full run.
    expect(await userPillCount(page, TOKEN)).toBe(0)

    // 2. Press Enter, waitIdle. Then refocus composer while idle+empty and press Tab.
    await page.keyboard.press('Enter')
    await expect
      .poll(async () => userPillCount(page, TOKEN), { timeout: 30_000, intervals: [250] })
      .toBe(1)
    await waitIdle(page)
    expect(await userPillCount(page, TOKEN)).toBe(1)
    await expect(composer).toHaveValue('')
    await expect(
      page.locator('[data-slot="transcript"]').getByText(/fake-answer\[FIRST11LINE/),
    ).toBeVisible()
    // Idle Tab with no running text moves focus out of the textarea normally — no queue hijack.
    await composer.click()
    await expect(composer).toBeFocused()
    await expect(composer).toHaveValue('')
    await composer.press('Tab')
    await expect(composer).not.toBeFocused()
    expect(await userPillCount(page, TOKEN)).toBe(1)

    // 3. Check failure conditions: Shift+Enter sending, Enter failing to send idle text,
    // or idle Tab being hijacked into queueing — covered by the steps above.
  })
})
