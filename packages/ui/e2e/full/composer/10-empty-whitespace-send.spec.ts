/**
 * Composer empty/whitespace send (§6): trimmed-empty input keeps 送信 disabled and Enter
 * submits nothing (no pill, no fake-provider call); spaces around a real token are trimmed
 * on send and create exactly one turn. Standalone under playwright.config.ts (KODAMA_E2E_SUITE=full) via
 * e2e/boot.ts.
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

const TOKEN = 'WS10TOKEN'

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

  test('Empty and whitespace-only send never submits', async () => {
    const composer = page.getByLabel(/にメッセージ/)
    const sendButton = page.getByRole('button', { name: '送信' })
    const callsBefore = (await fakeState()).calls.length

    // 1. Fresh seeded stack, idle. Assert initial 送信 disabled. Fill three spaces, then press Enter in the textarea.
    await expect(sendButton).toBeDisabled()
    await composer.fill('   ')
    await expect(composer).toHaveValue('   ')
    await expect(sendButton).toBeDisabled()
    await composer.press('Enter')
    await waitIdle(page)
    // Enter sent nothing: text is still in the composer, no pill, no new fake-provider call.
    await expect(composer).toHaveValue('   ')
    await expect(sendButton).toBeDisabled()
    // Token-scoped only: earlier serial files share this stack's history (approval/
    // composer files run first), so a global pill count of 0 is never valid here.
    expect(await userPillCount(page, TOKEN)).toBe(0)
    expect((await fakeState()).calls.length).toBe(callsBefore)

    // 2. Fill spaces plus a real token, send, waitIdle.
    await composer.fill('   ' + TOKEN)
    await expect(sendButton).toBeEnabled()
    await composer.press('Enter')
    await expect
      .poll(async () => userPillCount(page, TOKEN), { timeout: 30_000, intervals: [250] })
      .toBe(1)
    await waitIdle(page)
    expect(await userPillCount(page, TOKEN)).toBe(1)
    await expect(composer).toHaveValue('')
    const newCalls = (await fakeState()).calls.slice(callsBefore)
    expect(newCalls).toHaveLength(1)
    expect(newCalls[0]?.status).toBe('completed')
    expect(newCalls[0]?.lastUserText).toBe(TOKEN)

    // 3. Check failure conditions: whitespace Enter creating a pill/call, or send becoming
    // enabled for whitespace-only text — covered by the step 1 assertions above.
  })
})
