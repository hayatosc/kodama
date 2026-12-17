import { expect, test, type Page } from '@playwright/test'
import {
  ensureWorkspace,
  fakeControl,
  fakeState,
  isRunning,
  userPillCount,
  waitIdle,
  waitTranscriptLoaded,
} from '../../../support/boot.ts'

const TOKEN_A = 'STOP19A'
const TOKEN_B = 'STOP19B'
const TOKEN_C = 'STOP19C'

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

  test('Queue-then-stop withdrawal verified against fake call log', async () => {
    const composer = page.getByLabel(/にメッセージ/)
    const stopButton = page.getByRole('button', { name: '停止' })
    const queueGroup = page.locator('[aria-label="送信前のメッセージ"]')
    try {
      const callsBefore = (await fakeState()).calls.length
      await fakeControl({ delayMs: 8000 })
      await composer.click()
      await composer.fill(TOKEN_A)
      await composer.press('Enter')
      await expect
        .poll(async () => isRunning(page), { timeout: 30_000, intervals: [250] })
        .toBe(true)
      await composer.fill(TOKEN_B)
      await composer.press('Tab')
      await expect(queueGroup).toContainText('キュー 1')
      await expect(queueGroup).toContainText(TOKEN_B)
      await expect(composer).toHaveValue('')
      expect(await userPillCount(page, TOKEN_A)).toBe(1)
      expect(await userPillCount(page, TOKEN_B)).toBe(0)

      await stopButton.click()
      await fakeControl({ delayMs: 0 })
      await waitIdle(page)
      expect(await userPillCount(page, TOKEN_A)).toBe(1)
      await expect(
        page.locator('[data-slot="transcript"]').getByText(new RegExp('fake-answer\\[' + TOKEN_A)),
      ).toHaveCount(0)
      expect(await userPillCount(page, TOKEN_B)).toBe(0)
      await expect(
        page.locator('[data-slot="transcript"]').getByText(new RegExp('fake-answer\\[' + TOKEN_B)),
      ).toHaveCount(0)
      const newCalls = (await fakeState()).calls.slice(callsBefore)
      expect(newCalls.some((c) => c.lastUserText === TOKEN_B)).toBe(false)
      expect(newCalls.some((c) => c.userTexts.some((t) => t.includes(TOKEN_B)))).toBe(false)
      const callA = newCalls.find((c) => c.lastUserText === TOKEN_A)
      expect(callA?.aborted).toBe(true)
      expect(callA?.status).toBe('aborted')
      await expect(queueGroup.filter({ hasText: TOKEN_B })).toHaveCount(0)

      await composer.fill(TOKEN_C)
      await composer.press('Enter')
      await expect
        .poll(async () => userPillCount(page, TOKEN_C), { timeout: 30_000, intervals: [250] })
        .toBe(1)
      await waitIdle(page)
      expect(await userPillCount(page, TOKEN_C)).toBe(1)
      await expect(
        page.locator('[data-slot="transcript"]').getByText(new RegExp('fake-answer\\[' + TOKEN_C)),
      ).toHaveCount(1)
      expect(await userPillCount(page, TOKEN_B)).toBe(0)
      const callsAfterC = (await fakeState()).calls.slice(callsBefore)
      expect(callsAfterC.some((c) => c.lastUserText === TOKEN_B)).toBe(false)
    } finally {
      await fakeControl({ delayMs: 0 })
      await waitIdle(page).catch(() => {})
    }
  })
})
