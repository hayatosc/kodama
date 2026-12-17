import { expect, test, type Page } from '@playwright/test'
import {
  ensureWorkspace,
  fakeControl,
  fakeState,
  userPillCount,
  waitIdle,
  waitTranscriptLoaded,
} from '../../../support/boot.ts'

const TOKEN = 'IME12TOKEN'
const PROBE = 'IME12PROBE'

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

  test('IME composition Enter never sends', async () => {
    const composer = page.getByLabel(/にメッセージ/)
    try {
      await composer.click()
      await composer.fill(PROBE)
      await composer.evaluate((el) => {
        if (!(el instanceof HTMLTextAreaElement)) return
        el.focus()
        el.dispatchEvent(
          new KeyboardEvent('keydown', {
            key: 'Enter',
            code: 'Enter',
            bubbles: true,
            cancelable: true,
          }),
        )
      })
      await expect
        .poll(async () => userPillCount(page, PROBE), { timeout: 30_000, intervals: [250] })
        .toBe(1)
      await waitIdle(page)
      expect(await userPillCount(page, PROBE)).toBe(1)

      const callsBefore = (await fakeState()).calls.length
      await composer.fill(TOKEN)
      await composer.evaluate((el) => {
        if (!(el instanceof HTMLTextAreaElement)) return
        el.focus()
        el.dispatchEvent(
          new CompositionEvent('compositionstart', { bubbles: true, data: el.value }),
        )
        el.dispatchEvent(
          new KeyboardEvent('keydown', {
            key: 'Enter',
            code: 'Enter',
            isComposing: true,
            bubbles: true,
            cancelable: true,
          }),
        )
        const imeEnter = new KeyboardEvent('keydown', {
          key: 'Enter',
          code: 'Enter',
          bubbles: true,
          cancelable: true,
        })
        Object.defineProperty(imeEnter, 'keyCode', { value: 229 })
        el.dispatchEvent(imeEnter)
      })
      await waitIdle(page)
      await expect(composer).toHaveValue(TOKEN)
      expect(await userPillCount(page, TOKEN)).toBe(0)
      const callsWhileComposing = (await fakeState()).calls.slice(callsBefore)
      expect(callsWhileComposing.some((c) => c.lastUserText === TOKEN)).toBe(false)
      expect(callsWhileComposing).toHaveLength(0)

      await composer.evaluate((el) => {
        if (!(el instanceof HTMLTextAreaElement)) return
        el.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, data: el.value }))
      })
      await composer.press('Enter')
      await expect
        .poll(async () => userPillCount(page, TOKEN), { timeout: 30_000, intervals: [250] })
        .toBe(1)
      await waitIdle(page)
      expect(await userPillCount(page, TOKEN)).toBe(1)
      expect(await userPillCount(page, PROBE)).toBe(1)
      await expect(composer).toHaveValue('')
      await expect(
        page.locator('[data-slot="transcript"]').getByText(new RegExp('fake-answer\\[' + TOKEN)),
      ).toHaveCount(1)
      const newCalls = (await fakeState()).calls.slice(callsBefore)
      const tokenCalls = newCalls.filter((c) => c.lastUserText === TOKEN)
      expect(tokenCalls).toHaveLength(1)
      expect(tokenCalls[0]?.status).toBe('completed')
    } finally {
      await fakeControl({ delayMs: 0 })
      await waitIdle(page).catch(() => {})
    }
  })
})
