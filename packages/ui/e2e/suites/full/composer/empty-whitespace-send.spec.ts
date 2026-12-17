import { expect, test, type Page } from '@playwright/test'
import {
  ensureWorkspace,
  fakeControl,
  fakeState,
  userPillCount,
  waitIdle,
  waitTranscriptLoaded,
} from '../../../support/boot.ts'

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

    await expect(sendButton).toBeDisabled()
    await composer.fill('   ')
    await expect(composer).toHaveValue('   ')
    await expect(sendButton).toBeDisabled()
    await composer.press('Enter')
    await waitIdle(page)
    await expect(composer).toHaveValue('   ')
    await expect(sendButton).toBeDisabled()
    expect(await userPillCount(page, TOKEN)).toBe(0)
    expect((await fakeState()).calls.length).toBe(callsBefore)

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
  })
})
