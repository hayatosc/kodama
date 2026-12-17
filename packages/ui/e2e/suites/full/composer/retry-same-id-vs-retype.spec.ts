import { expect, test, type Page, type Route } from '@playwright/test'
import {
  ensureWorkspace,
  fakeControl,
  fakeState,
  userPillCount,
  waitIdle,
  waitTranscriptLoaded,
} from '../../../support/boot.ts'

const TOKEN_RETYPE = 'RETYPE16'
const TOKEN_RESEND = 'RESEND16'
const TOKEN_DISCARD = 'DISCARD16'

const isSendInput = (url: URL): boolean => url.pathname.endsWith('/sendInput')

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

  test('Retype-as-new vs failed-list resend with same requestId; discard', async () => {
    const composer = page.getByLabel(/にメッセージ/)
    const sheetGroup = page.locator('[aria-label="送信前のメッセージ"]')
    const transcript = page.locator('[data-slot="transcript"]')
    const abortNextSendInput = async (): Promise<() => Promise<void>> => {
      let aborted = false
      const handler = async (route: Route): Promise<void> => {
        if (!aborted) {
          aborted = true
          await route.abort().catch(() => {})
          return
        }
        await route.continue().catch(() => {})
      }
      await page.route(isSendInput, handler)
      return async () => {
        await page.unroute(isSendInput, handler).catch(() => {})
      }
    }
    const failedItem = (token: string) =>
      sheetGroup
        .getByRole('region', { name: '送信に失敗したメッセージ' })
        .getByRole('listitem')
        .filter({ hasText: token })
    let releaseResendHold: () => void = () => {}
    try {
      const callsBefore = (await fakeState()).calls.length

      await composer.fill(TOKEN_RETYPE)
      await composer.press('Enter')
      await expect
        .poll(async () => userPillCount(page, TOKEN_RETYPE), { timeout: 30_000, intervals: [250] })
        .toBe(1)
      await waitIdle(page)
      expect(await userPillCount(page, TOKEN_RETYPE)).toBe(1)
      await composer.fill(TOKEN_RETYPE)
      await composer.press('Enter')
      await expect
        .poll(async () => userPillCount(page, TOKEN_RETYPE), { timeout: 30_000, intervals: [250] })
        .toBe(2)
      await waitIdle(page)
      expect(await userPillCount(page, TOKEN_RETYPE)).toBe(2)
      await expect(transcript.getByText(new RegExp('fake-answer\\[' + TOKEN_RETYPE))).toHaveCount(2)
      const retypeCalls = (await fakeState()).calls
        .slice(callsBefore)
        .filter((c) => c.lastUserText === TOKEN_RETYPE)
      expect(retypeCalls).toHaveLength(2)
      expect(retypeCalls.every((c) => c.status === 'completed')).toBe(true)

      const unrouteAbort = await abortNextSendInput()
      await composer.fill(TOKEN_RESEND)
      await composer.press('Enter')
      const resendItem = failedItem(TOKEN_RESEND)
      await expect(resendItem).toBeVisible({ timeout: 30_000 })
      await expect(resendItem.getByRole('button', { name: '再送' })).toBeEnabled()
      await expect(resendItem.getByRole('button', { name: '破棄' })).toBeEnabled()
      expect(await userPillCount(page, TOKEN_RESEND)).toBe(0)
      await unrouteAbort()

      let held = false
      const holdGate = new Promise<void>((resolve) => {
        releaseResendHold = resolve
      })
      const holdHandler = async (route: Route): Promise<void> => {
        if (!held) {
          held = true
          await holdGate
        }
        await route.continue().catch(() => {})
      }
      await page.route(isSendInput, holdHandler)
      await resendItem.getByRole('button', { name: '再送' }).click()
      const resendingButton = resendItem.getByRole('button', { name: '再送中' })
      await expect(resendingButton).toBeVisible()
      await expect(resendingButton).toBeDisabled()
      releaseResendHold()
      await page.unroute(isSendInput, holdHandler).catch(() => {})
      await expect
        .poll(async () => userPillCount(page, TOKEN_RESEND), { timeout: 30_000, intervals: [250] })
        .toBe(1)
      await waitIdle(page)
      expect(await userPillCount(page, TOKEN_RESEND)).toBe(1)
      await expect(transcript.getByText(new RegExp('fake-answer\\[' + TOKEN_RESEND))).toHaveCount(1)
      await expect(resendItem).toHaveCount(0)
      const resendCalls = (await fakeState()).calls
        .slice(callsBefore)
        .filter((c) => c.lastUserText === TOKEN_RESEND)
      expect(resendCalls).toHaveLength(1)
      expect(resendCalls[0]?.status).toBe('completed')

      const unrouteAbort2 = await abortNextSendInput()
      await composer.fill(TOKEN_DISCARD)
      await composer.press('Enter')
      const discardItem = failedItem(TOKEN_DISCARD)
      await expect(discardItem).toBeVisible({ timeout: 30_000 })
      expect(await userPillCount(page, TOKEN_DISCARD)).toBe(0)
      await unrouteAbort2()
      await discardItem.getByRole('button', { name: '破棄' }).click()
      await expect(discardItem).toHaveCount(0)
      expect(await userPillCount(page, TOKEN_DISCARD)).toBe(0)
      await expect(transcript.getByText(new RegExp('fake-answer\\[' + TOKEN_DISCARD))).toHaveCount(
        0,
      )
      const allCalls = (await fakeState()).calls.slice(callsBefore)
      expect(
        allCalls.some(
          (c) =>
            c.lastUserText === TOKEN_DISCARD || c.userTexts.some((t) => t.includes(TOKEN_DISCARD)),
        ),
      ).toBe(false)
    } finally {
      releaseResendHold()
      await page.unrouteAll({ behavior: 'wait' }).catch(() => {})
      await fakeControl({ delayMs: 0 }).catch(() => {})
      for (const token of [TOKEN_RESEND, TOKEN_DISCARD]) {
        const discard = failedItem(token).getByRole('button', { name: '破棄' })
        if (await discard.isVisible().catch(() => false)) {
          await discard.click().catch(() => {})
        }
      }
      await waitIdle(page).catch(() => {})
    }
  })
})
