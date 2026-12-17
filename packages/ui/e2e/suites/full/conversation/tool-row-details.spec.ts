import { expect, test, type Page } from '@playwright/test'
import {
  ensureWorkspace,
  fakeControl,
  userPillCount,
  waitIdle,
  waitTranscriptLoaded,
} from '../../../support/boot.ts'

const TOKEN = 'TOOL06TOKEN'

test.describe.serial('§5 Conversation, transcript, markdown and tools', () => {
  let page: Page
  const pageErrors: string[] = []

  test.beforeAll(async ({ browser }) => {
    test.setTimeout(600_000)
    page = await browser.newPage()
    page.on('pageerror', (error) => {
      pageErrors.push(String(error))
    })
    await ensureWorkspace(page, 'sk-fake-e2e-key-0123456789')
    await waitTranscriptLoaded(page)
    await waitIdle(page)
    await fakeControl({ delayMs: 0 })
  })

  test.afterAll(async () => {
    await page.close()
  })

  test('Tool row from [e2e:tool]: closed details, expand args/result, copy buttons', async () => {
    const composer = page.getByLabel(/にメッセージ/)
    const transcript = page.locator('[data-slot="transcript"]')
    const details = transcript.locator('details').filter({ hasText: 'current_time' })
    const summary = details.locator('summary')
    const argsCopy = details.getByRole('button', { name: /^引数をコピー/ })
    const resultCopy = details.getByRole('button', { name: /^結果をコピー/ })

    try {
      await composer.fill('[e2e:tool] ' + TOKEN)
      await composer.press('Enter')
      await expect
        .poll(async () => userPillCount(page, TOKEN), { timeout: 30_000, intervals: [250] })
        .toBe(1)
      await waitIdle(page)
      expect(await userPillCount(page, TOKEN)).toBe(1)
      await expect(summary).toContainText('current_time')
      await expect(summary).toContainText(/0\.0s/)
      await expect
        .poll(
          async () => details.evaluate((el) => (el instanceof HTMLDetailsElement ? el.open : null)),
          { timeout: 10_000, intervals: [250] },
        )
        .toBe(false)

      await page.context().grantPermissions(['clipboard-write'])
      await summary.click()
      await expect
        .poll(
          async () => details.evaluate((el) => (el instanceof HTMLDetailsElement ? el.open : null)),
          { timeout: 10_000, intervals: [250] },
        )
        .toBe(true)
      await expect(details.getByText('引数', { exact: true })).toBeVisible()
      await expect(details.getByText('{}', { exact: true })).toBeVisible()
      await expect(details.getByText('結果', { exact: true })).toBeVisible()
      await expect(argsCopy).toBeVisible()
      await expect(resultCopy).toBeVisible()
      await argsCopy.click()
      await expect
        .poll(
          async () => /コピーしました/.test((await argsCopy.getAttribute('aria-label')) ?? ''),
          { timeout: 5_000, intervals: [100] },
        )
        .toBe(true)

      await page.reload()
      await waitTranscriptLoaded(page)
      await waitIdle(page)
      expect(await userPillCount(page, TOKEN)).toBe(1)
      await expect(transcript.getByText('fake-answer[[e2e:tool] ' + TOKEN + ']')).toHaveCount(1)

      expect(pageErrors).toEqual([])
    } finally {
      await fakeControl({ delayMs: 0 }).catch(() => {})
    }
  })
})
