/**
 * Tab followUp queue (§6/§9): a Tab-while-running send is enumerated in the
 * 送信前のメッセージ sheet as キュー 1 before its run starts, stays unplaced until the
 * first turn completes, and is then answered exactly once in call order. Delta over
 * installation.spec.ts (exactly-once core) is the sheet enumeration. Standalone under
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

const TOKEN_A = 'QUEUE18A'
const TOKEN_B = 'QUEUE18B'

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

  test('Tab followUp queue: sheet enumeration and exactly-once order', async () => {
    const composer = page.getByLabel(/にメッセージ/)
    const queueGroup = page.locator('[aria-label="送信前のメッセージ"]')
    try {
      // 1. Fresh seeded stack. Set delayMs 8000, send token QUEUE18A, poll
      // isRunning=true, fill token QUEUE18B, press Tab, then poll (expect.poll, no fixed
      // sleep) for the queue group.
      const callsBefore = (await fakeState()).calls.length
      await fakeControl({ delayMs: 8000 })
      await composer.click()
      await composer.fill(TOKEN_A)
      await composer.press('Enter')
      await expect
        .poll(async () => isRunning(page), { timeout: 30_000, intervals: [250] })
        .toBe(true)
      await composer.fill(TOKEN_B)
      await expect(page.getByText('Tab でキューに追加')).toBeVisible()
      await composer.press('Tab')
      await expect(queueGroup).toContainText('キュー 1')
      await expect(queueGroup).toContainText(TOKEN_B)
      await expect(composer).toHaveValue('')
      await expect(composer).toBeFocused()
      expect(await userPillCount(page, TOKEN_A)).toBe(1)
      expect(await userPillCount(page, TOKEN_B)).toBe(0)

      // 2. Reset delayMs 0, waitIdle, compare fake call order by token.
      await fakeControl({ delayMs: 0 })
      // Poll placement first: right after the reset the follow-up run may not have
      // started yet, so waitIdle alone could report a false idle before B is placed.
      await expect
        .poll(async () => userPillCount(page, TOKEN_B), { timeout: 60_000, intervals: [250] })
        .toBe(1)
      await waitIdle(page)
      expect(await userPillCount(page, TOKEN_A)).toBe(1)
      expect(await userPillCount(page, TOKEN_B)).toBe(1)
      await expect(
        page.locator('[data-slot="transcript"]').getByText(new RegExp('fake-answer\\[' + TOKEN_A)),
      ).toHaveCount(1)
      await expect(
        page.locator('[data-slot="transcript"]').getByText(new RegExp('fake-answer\\[' + TOKEN_B)),
      ).toHaveCount(1)
      const newCalls = (await fakeState()).calls.slice(callsBefore)
      const callsA = newCalls.filter((c) => c.lastUserText === TOKEN_A)
      const callsB = newCalls.filter((c) => c.lastUserText === TOKEN_B)
      expect(callsA).toHaveLength(1)
      expect(callsB).toHaveLength(1)
      expect(callsA[0]?.status).toBe('completed')
      expect(callsB[0]?.status).toBe('completed')
      // A completes before B is called: B starts no earlier than A's completion.
      expect(callsA[0]?.endedAt ?? Number.MAX_SAFE_INTEGER).toBeLessThanOrEqual(
        callsB[0]?.startedAt ?? Number.MIN_SAFE_INTEGER,
      )
      expect((callsB[0]?.id ?? 0) > (callsA[0]?.id ?? 0)).toBe(true)
    } finally {
      await fakeControl({ delayMs: 0 })
      await waitIdle(page).catch(() => {})
    }

    // 3. Check failure conditions: queue sheet never enumerating the admitted followUp
    // while running, B pill before A completes, or call order inverting — covered above.
  })
})
