/**
 * Composer length boundary (§6/§9): exactly 16,000 trimmed chars is sendable, 16,001 is
 * aria-invalid with the exact composer status text and a disabled 送信; surrounding spaces
 * do not count toward the limit. Standalone under playwright.config.ts (KODAMA_E2E_SUITE=full) via
 * e2e/boot.ts.
 *
 * @module
 */
import { expect, test, type Page } from '@playwright/test'
import { ensureWorkspace, waitIdle, waitTranscriptLoaded } from '../../boot.ts'

const STATUS_TEXT = '送信するにはメッセージを16,000文字以内に短くしてください。'
const AT_LIMIT = 'a'.repeat(16_000)
const OVER_LIMIT = 'a'.repeat(16_001)

test.describe.serial('§6 Composer and sending (§9 contracts)', () => {
  let page: Page

  test.beforeAll(async ({ browser }) => {
    test.setTimeout(600_000)
    page = await browser.newPage()
    await ensureWorkspace(page, 'sk-fake-e2e-key-0123456789')
    await waitTranscriptLoaded(page)
    await waitIdle(page)
  })

  test.afterAll(async () => {
    await page.close()
  })

  test('16,000-char limit boundary: 16000 ok, 16001 invalid, trimmed length', async () => {
    const composer = page.getByLabel(/にメッセージ/)
    const sendButton = page.getByRole('button', { name: '送信' })
    // Scoped to the composer: other role=status elements (transcript, profile) never match.
    const lengthStatus = page
      .locator('[data-slot="composer"]')
      .getByRole('status')
      .filter({ hasText: STATUS_TEXT })

    // 1. Fresh seeded stack. Fill textarea with exactly 16000 chars (a×16000).
    await composer.fill(AT_LIMIT)
    await expect(composer).toHaveValue(AT_LIMIT)
    await expect(composer).toHaveAttribute('aria-invalid', 'false')
    await expect(sendButton).toBeEnabled()
    await expect(lengthStatus).toHaveCount(0)

    // 2. Append one char (16001). Read the composer status text and send button state.
    await composer.fill(OVER_LIMIT)
    await expect(composer).toHaveValue(OVER_LIMIT)
    await expect(composer).toHaveAttribute('aria-invalid', 'true')
    await expect(lengthStatus).toHaveText(STATUS_TEXT)
    await expect(lengthStatus).toBeVisible()
    await expect(sendButton).toBeDisabled()

    // 3. Replace with space + a×16000 + space (trimmed length 16000), then a×16001 wrapped in spaces (trimmed 16001), then clear.
    await composer.fill(' ' + AT_LIMIT + ' ')
    await expect(composer).toHaveValue(' ' + AT_LIMIT + ' ')
    await expect(composer).toHaveAttribute('aria-invalid', 'false')
    await expect(sendButton).toBeEnabled()
    await expect(lengthStatus).toHaveCount(0)
    await composer.fill(' ' + OVER_LIMIT + ' ')
    await expect(composer).toHaveValue(' ' + OVER_LIMIT + ' ')
    await expect(composer).toHaveAttribute('aria-invalid', 'true')
    await expect(lengthStatus).toHaveText(STATUS_TEXT)
    await expect(sendButton).toBeDisabled()
    await composer.fill('')
    await expect(composer).toHaveValue('')
    await expect(composer).toHaveAttribute('aria-invalid', 'false')
    await expect(sendButton).toBeDisabled()
    await expect(lengthStatus).toHaveCount(0)

    // 4. Check failure conditions: 16001 being sendable, 16000 being blocked, the status
    // text differing, or invalid state for trimmed-16000 input — covered above.
  })
})
