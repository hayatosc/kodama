import { expect, test, type Page } from '@playwright/test'
import {
  ensureWorkspace,
  fakeControl,
  fakeState,
  userPillCount,
  waitIdle,
  waitTranscriptLoaded,
} from '../../../support/boot.ts'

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
      const callsBefore = (await fakeState()).calls.length
      await fakeControl({ failNext401: 1, delayMs: 0 })
      await composer.fill(FAIL_TOKEN)
      await composer.press('Enter')
      await expect
        .poll(async () => userPillCount(page, FAIL_TOKEN), { timeout: 30_000, intervals: [250] })
        .toBe(1)
      await waitIdle(page)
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

      await page.reload()
      await waitTranscriptLoaded(page)
      await expect(
        transcript.getByText('応答できませんでした', { exact: true }).first(),
      ).toBeVisible()
      expect(await userPillCount(page, FAIL_TOKEN)).toBe(1)
      expect((await fakeState()).calls).toHaveLength(callsBefore + 1)
      const callsBeforeRecovery = (await fakeState()).calls.length
      await fakeControl({ failNext401: 0, delayMs: 0 })
      await composer.fill(RECOVER_TOKEN)
      await composer.press('Enter')
      await expect
        .poll(async () => userPillCount(page, RECOVER_TOKEN), { timeout: 30_000, intervals: [250] })
        .toBe(1)
      await waitIdle(page)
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
    } finally {
      await fakeControl({ failNext401: 0, delayMs: 0 }).catch(() => {})
    }
  })
})
