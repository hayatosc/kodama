/**
 * Conversation rendering (§5): a user message containing HTML/markdown syntax is shown as
 * literal plain text in the user pill, while the assistant (fake-provider echo) bubble is
 * rendered as markdown. Verified against the seeded agents stack; standalone under
 * playwright.config.ts (KODAMA_E2E_SUITE=full) via e2e/boot.ts.
 *
 * @module
 */
import { expect, test, type Page } from '@playwright/test'
import { ensureWorkspace, userPillCount, waitIdle, waitTranscriptLoaded } from '../../boot.ts'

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

    // 1. Fresh seeded stack. Send payload: <b>INJ07TOKEN</b> **notbold-at-user** <script>alert(1)</script> plus a markdown link shape, via fill + Enter. Poll until the pill with INJ07TOKEN exists and waitIdle.
    await composer.fill(PAYLOAD)
    await composer.press('Enter')
    await expect
      .poll(async () => userPillCount(page, 'INJ07TOKEN'), { timeout: 30_000, intervals: [250] })
      .toBe(1)
    await waitIdle(page)
    // The pill text is the literal payload (prefixed only by the sr-only あなた: label),
    // with no b/strong/script/a descendants: user text is never markdown-parsed (§5).
    await expect(pill).toHaveCount(1)
    await expect(pill).toContainText(PAYLOAD)
    await expect(pill.locator('b, strong, script, a')).toHaveCount(0)

    // 2. Inspect the assistant echo bubble inside the transcript.
    // Assistant side is markdown: **…** renders as strong in the fake echo (§5).
    await expect(transcript.locator('strong').filter({ hasText: 'notbold-at-user' })).toBeVisible()
    expect(pageErrors).toEqual([])

    // 3. Check failure conditions: bold/b/script elements inside the user pill, payload
    // markup executing, or the literal payload altered in the pill (§5/§10) — covered by
    // the literal-text and zero-descendant assertions in step 1 above.
  })
})
