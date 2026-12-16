/**
 * Provider 401 settles the turn unanswered, then a recovery send works (§5/§9/§10.5):
 * with fakeControl failNext401=1 the turn reaches a terminal failed state — the user pill
 * is placed exactly once, no fake echo for that token appears in the transcript, and the
 * terminal failed title 応答できませんでした (probed live; the cold attempt-error title
 * モデルの呼び出しでエラーが発生しました does not appear) is shown in the transcript while
 * the composer returns to idle. The exact provider error text is never asserted (§0/§11).
 * After resetting failNext401=0 a fresh token echoes exactly once and the failed token is
 * neither retried nor duplicated. Standalone under playwright.config.ts (KODAMA_E2E_SUITE=full) via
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

const FAIL_TOKEN = 'FAIL40TOKEN'
const RECOVER_TOKEN = 'RECOVER40TOKEN'

test.describe.serial('§8 Settings dialog, agents lifecycle and §8.2 credentials', () => {
  let page: Page

  test.beforeAll(async ({ browser }) => {
    test.setTimeout(600_000)
    page = await browser.newPage()
    await page.setViewportSize({ width: 1280, height: 800 })
    await ensureWorkspace(page, 'sk-fake-e2e-key-0123456789')
    await waitTranscriptLoaded(page)
    await waitIdle(page)
    await fakeControl({ delayMs: 0 })
  })

  test.afterAll(async () => {
    await page.close()
  })

  test('Provider 401 settles turn unanswered, then recovery send works', async () => {
    const composer = page.getByRole('textbox', { name: 'Kodamaにメッセージ', exact: true })
    const sendButton = page.getByRole('button', { name: '送信', exact: true })
    const transcript = page.locator('[data-slot="transcript"]')
    const transcriptEchoCount = async (token: string): Promise<number> => {
      const text = (await transcript.textContent()) ?? ''
      return text.split('fake-answer[' + token + ']').length - 1
    }

    try {
      // 1. Fresh seeded stack. Reference installation.spec.ts 401-then-followUp flow for the
      // queued-behind-failure core (§13). Delta: wrong-key registration is indistinguishable
      // in fake mode (fake ignores Authorization), so simulate the 401 with fakeControl
      // failNext401=1 (mechanism only) and assert terminal outcomes, never exact provider
      // error text (§0/§11).
      const callsBefore = (await fakeState()).calls.length
      await fakeControl({ failNext401: 1, delayMs: 0 })
      await composer.fill(FAIL_TOKEN)
      await composer.press('Enter')
      // Poll the pill before waitIdle: right after send the run may not be visible yet, so
      // waitIdle alone could return on a false idle.
      await expect
        .poll(async () => userPillCount(page, FAIL_TOKEN), { timeout: 30_000, intervals: [250] })
        .toBe(1)
      await waitIdle(page)
      // Terminal settle: pill exactly once, no echo for that token, terminal failed title
      // present in the transcript (probed live), composer back to idle and enabled.
      expect(await userPillCount(page, FAIL_TOKEN)).toBe(1)
      await expect(
        transcript.getByText('応答できませんでした', { exact: true }).first(),
      ).toBeVisible()
      await expect
        .poll(async () => transcriptEchoCount(FAIL_TOKEN), { timeout: 30_000, intervals: [250] })
        .toBe(0)
      await expect(composer).toBeEnabled()
      await expect(composer).toHaveValue('')
      await expect(sendButton).toBeDisabled()
      await expect(page.getByRole('button', { name: '停止', exact: true })).toBeHidden()
      const failedCalls = (await fakeState()).calls.slice(callsBefore)
      expect(failedCalls).toHaveLength(1)
      expect(failedCalls[0]?.status).toBe('failed401')
      expect(failedCalls[0]?.lastUserText).toBe(FAIL_TOKEN)

      // 2. Reset failNext401=0/delayMs=0, send a fresh token, waitIdle.
      const callsBeforeRecovery = (await fakeState()).calls.length
      await fakeControl({ failNext401: 0, delayMs: 0 })
      await composer.fill(RECOVER_TOKEN)
      await composer.press('Enter')
      await expect
        .poll(async () => userPillCount(page, RECOVER_TOKEN), { timeout: 30_000, intervals: [250] })
        .toBe(1)
      await waitIdle(page)
      // Recovery: new token echoes exactly once; the failed token is not retried/duplicated.
      expect(await userPillCount(page, RECOVER_TOKEN)).toBe(1)
      expect(await userPillCount(page, FAIL_TOKEN)).toBe(1)
      await expect
        .poll(async () => transcriptEchoCount(RECOVER_TOKEN), { timeout: 30_000, intervals: [250] })
        .toBe(1)
      await expect
        .poll(async () => transcriptEchoCount(FAIL_TOKEN), { timeout: 30_000, intervals: [250] })
        .toBe(0)
      const recoveryCalls = (await fakeState()).calls.slice(callsBeforeRecovery)
      expect(recoveryCalls).toHaveLength(1)
      expect(recoveryCalls[0]?.status).toBe('completed')
      expect(recoveryCalls[0]?.lastUserText).toBe(RECOVER_TOKEN)
      await expect(composer).toBeEnabled()
      await expect(composer).toHaveValue('')

      // 3. Check failure conditions: turn retrying forever, echo appearing for the 401 token,
      // duplicate pills, or exact provider error strings being asserted — covered above; no
      // provider error text is asserted anywhere in this file.
    } finally {
      await fakeControl({ failNext401: 0, delayMs: 0 }).catch(() => {})
    }
  })
})
