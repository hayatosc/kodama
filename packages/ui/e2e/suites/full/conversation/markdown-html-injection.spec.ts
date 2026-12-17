import { expect, test, type Page } from '@playwright/test'
import {
  ensureWorkspace,
  userPillCount,
  waitIdle,
  waitTranscriptLoaded,
} from '../../../support/boot.ts'

const PAYLOAD =
  '<b>INJ07TOKEN</b> **notbold-at-user** <script>alert(1)</script> [linktext](https://example.com)'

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
  })

  test.afterAll(async () => {
    await page.close()
  })

  test('Markdown/HTML injection: user pill is literal, assistant bubble is markdown', async () => {
    const composer = page.getByLabel(/にメッセージ/)
    const transcript = page.locator('[data-slot="transcript"]')
    const pill = page.locator('[data-role="user"]').filter({ hasText: 'INJ07TOKEN' })

    await composer.fill(PAYLOAD)
    await composer.press('Enter')
    await expect
      .poll(async () => userPillCount(page, 'INJ07TOKEN'), { timeout: 30_000, intervals: [250] })
      .toBe(1)
    await waitIdle(page)
    await expect(pill).toHaveCount(1)
    await expect(pill).toContainText(PAYLOAD)
    await expect(pill.locator('b, strong, script, a')).toHaveCount(0)

    await expect(transcript.locator('strong').filter({ hasText: 'notbold-at-user' })).toBeVisible()
    expect(pageErrors).toEqual([])
  })
})
