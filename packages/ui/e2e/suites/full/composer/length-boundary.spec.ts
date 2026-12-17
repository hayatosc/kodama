import { expect, test, type Page } from '@playwright/test'
import { ensureWorkspace, waitIdle, waitTranscriptLoaded } from '../../../support/boot.ts'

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
    const lengthStatus = page
      .locator('[data-slot="composer"]')
      .getByRole('status')
      .filter({ hasText: STATUS_TEXT })

    await composer.fill(AT_LIMIT)
    await expect(composer).toHaveValue(AT_LIMIT)
    await expect(composer).toHaveAttribute('aria-invalid', 'false')
    await expect(sendButton).toBeEnabled()
    await expect(lengthStatus).toHaveCount(0)

    await composer.fill(OVER_LIMIT)
    await expect(composer).toHaveValue(OVER_LIMIT)
    await expect(composer).toHaveAttribute('aria-invalid', 'true')
    await expect(lengthStatus).toHaveText(STATUS_TEXT)
    await expect(lengthStatus).toBeVisible()
    await expect(sendButton).toBeDisabled()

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
  })
})
