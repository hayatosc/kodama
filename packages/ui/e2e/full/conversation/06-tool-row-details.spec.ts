/**
 * Tool row from [e2e:tool] (§5): the current_time tool call renders as a native
 * details row closed by default; expanding it shows 引数 JSON {} and 結果 JSON, each
 * with a copy button whose accessible name flips to the …コピーしました form for
 * ~1.4s after a successful click. Clipboard-write permission is granted in-test
 * (without it headless Chromium flips the name to …コピーできませんでした instead,
 * as observed during generation). After reload only committed text exactly-once is
 * asserted — tool-row survival is never asserted (§11). Standalone under
 * playwright.config.ts (KODAMA_E2E_SUITE=full) via e2e/boot.ts.
 *
 * @module
 */
import { expect, test, type Page } from '@playwright/test'
import {
  ensureWorkspace,
  fakeControl,
  userPillCount,
  waitIdle,
  waitTranscriptLoaded,
} from '../../boot.ts'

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
      // 1. Fresh seeded stack, fake delay 0. Send a message starting with [e2e:tool]
      // followed by a unique marker token, then poll waitIdle (boot.ts).
      await composer.fill('[e2e:tool] ' + TOKEN)
      await composer.press('Enter')
      await expect
        .poll(async () => userPillCount(page, TOKEN), { timeout: 30_000, intervals: [250] })
        .toBe(1)
      await waitIdle(page)
      expect(await userPillCount(page, TOKEN)).toBe(1)
      await expect(summary).toContainText('current_time')
      await expect(summary).toContainText(/0\.0s/)
      // The native details row is closed by default.
      await expect
        .poll(
          async () => details.evaluate((el) => (el instanceof HTMLDetailsElement ? el.open : null)),
          { timeout: 10_000, intervals: [250] },
        )
        .toBe(false)

      // 2. Click the summary to expand. Locate copy buttons by prefix, not exact name.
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
      // The accessible name flips to the …コピーしました form for about 1.4s; assert
      // within that window by prefix.
      await expect
        .poll(
          async () => /コピーしました/.test((await argsCopy.getAttribute('aria-label')) ?? ''),
          { timeout: 5_000, intervals: [100] },
        )
        .toBe(true)

      // 3. Reload the page, waitTranscriptLoaded, then waitIdle.
      await page.reload()
      await waitTranscriptLoaded(page)
      await waitIdle(page)
      // Committed user/assistant text is restored exactly once (§10.6); tool-row
      // survival after reload is not asserted (§11).
      expect(await userPillCount(page, TOKEN)).toBe(1)
      await expect(transcript.getByText('fake-answer[[e2e:tool] ' + TOKEN + ']')).toHaveCount(1)

      // 4. Check failure conditions: tool details start open, 引数/結果 missing after
      // expand, duplicate pills/echoes, or any §10 invariant breaks — covered by the
      // closed-by-default, expanded-content, exactly-once and pageerror assertions above.
      expect(pageErrors).toEqual([])
    } finally {
      await fakeControl({ delayMs: 0 }).catch(() => {})
    }
  })
})
