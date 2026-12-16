/**
 * Deterministic running-reload (§5/§9/§10.6): reloading the page mid-run restores the
 * placed message exactly once, the in-flight call completes exactly once, and no
 * connection-error screen or duplicate placement appears. Standalone under
 * playwright.config.ts (KODAMA_E2E_SUITE=full) via e2e/boot.ts.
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

const TOKEN = 'RELOAD22'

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

  test('Deterministic running-reload restores exactly once', async () => {
    const composer = page.getByLabel(/にメッセージ/)
    try {
      // 1. Fresh seeded stack. Set delayMs 8000, send token RELOAD22, poll isRunning=true, then page.reload() while still running.
      const callsBefore = (await fakeState()).calls.length
      await fakeControl({ delayMs: 8000 })
      await composer.click()
      await composer.fill(TOKEN)
      await composer.press('Enter')
      await expect
        .poll(async () => isRunning(page), { timeout: 30_000, intervals: [250] })
        .toBe(true)
      await page.reload()
      await waitTranscriptLoaded(page)
      await expect
        .poll(async () => userPillCount(page, TOKEN), { timeout: 30_000, intervals: [250] })
        .toBe(1)
      await expect(page.getByText('エージェントに接続できません')).toHaveCount(0)

      // 2. Poll waitIdle (reset delayMs 0 after reload in finally-safe order), then count echo inside transcript only and inspect fakeState.
      await fakeControl({ delayMs: 0 })
      await waitIdle(page)
      expect(await userPillCount(page, TOKEN)).toBe(1)
      await expect(
        page.locator('[data-slot="transcript"]').getByText(new RegExp('fake-answer\\[' + TOKEN)),
      ).toHaveCount(1)
      const newCalls = (await fakeState()).calls
        .slice(callsBefore)
        .filter((c) => c.lastUserText === TOKEN)
      expect(newCalls).toHaveLength(1)
      expect(newCalls[0]?.status).toBe('completed')
      await expect(page.getByText('エージェントに接続できません')).toHaveCount(0)
    } finally {
      await fakeControl({ delayMs: 0 })
      await waitIdle(page).catch(() => {})
    }

    // 3. Check failure conditions: pill duplicated/lost after reload, echo duplicated, a second provider call for the same placement, or a connection-error screen — covered by the steps above.
  })
})
