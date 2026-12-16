/**
 * IME composition Enter never sends (§6): while composing, Enter only confirms the
 * composition — the composer handler returns early on isComposing or keyCode 229, so no
 * pill is placed and no provider call is made; ending the composition and pressing a real
 * Enter then sends the same text exactly once. Standalone under
 * playwright.config.ts (KODAMA_E2E_SUITE=full) via e2e/boot.ts.
 *
 * Technique (verified during generation): synthetic events dispatched on the textarea via
 * element evaluate reach the Svelte keydown handler — a plain synthetic Enter (no
 * composing flags) sends, while the isComposing and keyCode-229 variants are blocked by
 * the guard. The probe below re-verifies reachability at runtime so a dispatch context
 * where synthetic events never reach the handler fails loudly instead of fake-passing;
 * the CDP Input.imeSetComposition fallback was not needed.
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
      // Reachability probe (also the working-technique evidence): a plain synthetic
      // Enter with no composing flags must reach the keydown handler and send. If this
      // probe ever fails, synthetic dispatch is not reaching the handler in this
      // context and the composition assertions below would be meaningless.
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

      // 1. Fresh seeded stack. Fill composer with a unique IME token. Dispatch a
      // composition Enter on the textarea via evaluate: compositionstart, then a keydown
      // KeyboardEvent with key Enter and isComposing=true (second variant keyCode 229),
      // bubbles=true.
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
        // Safari reports the confirming Enter after compositionend with keyCode 229.
        Object.defineProperty(imeEnter, 'keyCode', { value: 229 })
        el.dispatchEvent(imeEnter)
      })
      await waitIdle(page)
      // No pill and no fake-provider call while composing; text remains in the composer.
      await expect(composer).toHaveValue(TOKEN)
      expect(await userPillCount(page, TOKEN)).toBe(0)
      const callsWhileComposing = (await fakeState()).calls.slice(callsBefore)
      expect(callsWhileComposing.some((c) => c.lastUserText === TOKEN)).toBe(false)
      expect(callsWhileComposing).toHaveLength(0)

      // 2. End composition (compositionend) and press a real Enter via keyboard, waitIdle.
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

    // 3. Check failure conditions: composition Enter creating a pill/call, or the
    // post-composition Enter sending twice — covered by the steps above.
  })
})
