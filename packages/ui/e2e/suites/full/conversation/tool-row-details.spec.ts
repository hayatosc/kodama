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

  test('Tool details omit empty inputs and copy the displayed input and result', async () => {
    const composer = page.getByLabel(/にメッセージ/)
    const transcript = page.locator('[data-slot="transcript"]')
    const details = transcript.locator('details').filter({ hasText: '現在時刻の確認' })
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
      await expect(summary).toContainText('現在時刻の確認')
      await expect(summary).toContainText(/\d\.\ds/)
      await expect
        .poll(
          async () => details.evaluate((el) => (el instanceof HTMLDetailsElement ? el.open : null)),
          { timeout: 10_000, intervals: [250] },
        )
        .toBe(false)

      await page.context().grantPermissions(['clipboard-write', 'clipboard-read'])
      await summary.click()
      await expect
        .poll(
          async () => details.evaluate((el) => (el instanceof HTMLDetailsElement ? el.open : null)),
          { timeout: 10_000, intervals: [250] },
        )
        .toBe(true)
      await expect(details.getByText('引数', { exact: true })).toHaveCount(0)
      await expect(details.getByText('{}', { exact: true })).toHaveCount(0)
      await expect(details.getByText('結果', { exact: true })).toBeVisible()
      await expect(argsCopy).toHaveCount(0)
      await expect(resultCopy).toBeVisible()
      await resultCopy.click()
      await expect
        .poll(
          async () => /コピーしました/.test((await resultCopy.getAttribute('aria-label')) ?? ''),
          { timeout: 5_000, intervals: [100] },
        )
        .toBe(true)

      await expect
        .poll(() => page.evaluate(() => navigator.clipboard.readText()))
        .toBe(await details.locator('pre').innerText())

      await composer.fill('[e2e:discover] Kodama')
      await composer.press('Enter')
      const discovery = transcript
        .locator('details')
        .filter({ hasText: 'エージェントの検索' })
        .last()
      await expect(discovery).toHaveAttribute('data-state', 'done', { timeout: 30_000 })
      await waitIdle(page)
      await discovery.locator('summary').click()
      await expect(discovery.locator('pre').last()).toContainText('Kodama')
      await expect(discovery).not.toContainText(/agentId|nextCursor|[0-9a-f]{8}-[0-9a-f]{4}-/u)
      await discovery.getByRole('button', { name: '引数をコピー' }).click()
      await expect
        .poll(() => page.evaluate(() => navigator.clipboard.readText()))
        .toBe(await discovery.locator('pre').first().innerText())
      await expect(discovery.locator('pre').first()).toContainText('Kodama')

      await composer.fill('[e2e:fetch] not-a-url')
      await composer.press('Enter')
      const refused = transcript.locator('details').filter({ hasText: 'ウェブページの取得' }).last()
      await expect(refused).toHaveAttribute('data-state', 'error', { timeout: 30_000 })
      await waitIdle(page)
      await refused.locator('summary').click()
      await expect(refused).toContainText('開けない形式の URL です')
      await expect(refused).not.toContainText('invalid_url')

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
