import { expect, test, type Page } from '@playwright/test'
import {
  ensureWorkspace,
  fakeControl,
  userPillCount,
  waitIdle,
  waitTranscriptLoaded,
} from '../../../support/boot.ts'

const LINE1 = 'FIRST11LINE'
const TOKEN = 'SECOND11TOKEN'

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

  test('Shift+Enter newline, Enter send, idle Tab moves focus', async () => {
    const composer = page.getByLabel(/にメッセージ/)

    await composer.click()
    await composer.pressSequentially(LINE1)
    await page.keyboard.press('Shift+Enter')
    await composer.pressSequentially(TOKEN)
    await expect(composer).toHaveValue(LINE1 + '\n' + TOKEN)
    expect(await userPillCount(page, TOKEN)).toBe(0)

    await page.keyboard.press('Enter')
    await expect
      .poll(async () => userPillCount(page, TOKEN), { timeout: 30_000, intervals: [250] })
      .toBe(1)
    await waitIdle(page)
    expect(await userPillCount(page, TOKEN)).toBe(1)
    await expect(composer).toHaveValue('')
    await expect(
      page.locator('[data-slot="transcript"]').getByText(/fake-answer\[FIRST11LINE/),
    ).toBeVisible()
    await composer.click()
    await expect(composer).toBeFocused()
    await expect(composer).toHaveValue('')
    await composer.press('Tab')
    await expect(composer).not.toBeFocused()
    expect(await userPillCount(page, TOKEN)).toBe(1)
  })
})
