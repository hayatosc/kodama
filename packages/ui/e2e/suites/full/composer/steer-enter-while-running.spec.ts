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

const TOKEN_A = 'STEER17A'
const TOKEN_B = 'STEER17B'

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

  test('Steer with Enter while running; queue sheet labels it 割り込み', async () => {
    const composer = page.getByLabel(/にメッセージ/)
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
      await composer.press('Enter')
      await expect(queueGroup).toContainText('キュー 1')
      await expect(queueGroup).toContainText('割り込み')
      await expect(queueGroup).toContainText(TOKEN_B)
      await expect(composer).toHaveValue('')
      expect(await userPillCount(page, TOKEN_A)).toBe(1)
      expect(await userPillCount(page, TOKEN_B)).toBe(0)

      await fakeControl({ delayMs: 0 })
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
      const transcriptText = (await page.locator('[data-slot="transcript"]').textContent()) ?? ''
      const indexA = transcriptText.indexOf(TOKEN_A)
      const echoA = transcriptText.indexOf('fake-answer[' + TOKEN_A)
      const indexB = transcriptText.indexOf(TOKEN_B, echoA)
      expect(indexA).toBeGreaterThanOrEqual(0)
      expect(echoA).toBeGreaterThan(indexA)
      expect(indexB).toBeGreaterThan(echoA)
      const newCalls = (await fakeState()).calls.slice(callsBefore)
      const callsA = newCalls.filter((c) => c.lastUserText === TOKEN_A)
      const callsB = newCalls.filter((c) => c.lastUserText === TOKEN_B)
      expect(callsA).toHaveLength(1)
      expect(callsB).toHaveLength(1)
      expect(callsA[0]?.status).toBe('completed')
      expect(callsB[0]?.status).toBe('completed')
      expect((callsB[0]?.id ?? 0) > (callsA[0]?.id ?? 0)).toBe(true)
    } finally {
      await fakeControl({ delayMs: 0 })
      await waitIdle(page).catch(() => {})
    }
  })
})
