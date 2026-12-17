import { expect, test, type Page } from '@playwright/test'
import {
  ensureWorkspace,
  fakeControl,
  waitIdle,
  waitTranscriptLoaded,
} from '../../../support/boot.ts'

const NON_CALLBACK_URL = 'https://example.com/nope'
const LOOPBACK_URL = 'http://127.0.0.1:1455/auth/callback?code=probe'
const LOOPBACK_PLACEHOLDER = 'http://127.0.0.1:1455/auth/callback?code=…'

test.describe.serial('§8 Settings dialog, agents lifecycle and §8.2 credentials', () => {
  let page: Page

  test.beforeAll(async ({ browser }) => {
    test.setTimeout(600_000)
    page = await browser.newPage()
    await page.setViewportSize({ width: 1280, height: 800 })
    await ensureWorkspace(page, 'sk-fake-e2e-key-0123456789')
    await waitTranscriptLoaded(page)
    await waitIdle(page)
    await fakeControl({ delayMs: 0 })
  })

  test.afterAll(async () => {
    await page.close()
  })

  test('ChatGPT login card gating and cancel (real OAuth completion out of scope)', async () => {
    const settingsButton = page.getByRole('button', { name: '設定', exact: true })
    const settingsNav = page.getByRole('navigation', { name: '設定の項目' })
    const settingsDialog = page
      .locator('dialog')
      .filter({ has: page.locator('nav[aria-label="設定の項目"]') })
    const credentialsRegion = page.getByRole('region', { name: '登録済みの認証情報' })
    const chatgptCard = settingsDialog.locator('article').filter({ hasText: 'ChatGPT でログイン' })
    const loginButton = chatgptCard.getByRole('button', { name: 'ログイン', exact: true })
    const openButton = chatgptCard.getByRole('button', { name: 'ChatGPT を開く', exact: true })
    const callbackInput = chatgptCard.getByRole('textbox', {
      name: 'サインイン後にリダイレクトされたページの URL',
      exact: true,
    })
    const submitButton = chatgptCard.getByRole('button', {
      name: 'ログインして置き換える',
      exact: true,
    })
    const cancelButton = chatgptCard.getByRole('button', { name: 'キャンセル', exact: true })
    const openaiRow = credentialsRegion.getByRole('row').filter({ hasText: 'openai' })
    let popup: Page | undefined

    const expectCardResetAndTableUnchanged = async (rowTextBefore: string): Promise<void> => {
      await expect(loginButton).toBeVisible()
      await expect(chatgptCard.getByRole('button', { name: 'ログイン', exact: true })).toHaveCount(
        1,
      )
      await expect(openButton).toHaveCount(0)
      await expect(callbackInput).toHaveCount(0)
      await expect(submitButton).toHaveCount(0)
      await expect(cancelButton).toHaveCount(0)
      await expect
        .poll(async () => openaiRow.count(), { timeout: 30_000, intervals: [250] })
        .toBe(1)
      expect((await openaiRow.textContent())?.trim()).toBe(rowTextBefore)
      await expect(openaiRow).toContainText('有効')
    }

    try {
      await settingsButton.click()
      await expect(settingsDialog).toBeVisible()
      await settingsNav.getByRole('button', { name: '認証情報', exact: true }).click()
      await expect(credentialsRegion).toBeVisible()
      await expect(openaiRow).toBeVisible()
      await expect(credentialsRegion.getByText('有効', { exact: true }).first()).toBeVisible()
      const rowTextBefore = (await openaiRow.textContent())?.trim()
      if (!rowTextBefore) throw new Error('seeded openai row text was empty')
      await expect(chatgptCard.getByRole('heading', { name: 'ChatGPT でログイン' })).toBeVisible()
      await expect(loginButton).toBeVisible()
      await loginButton.click()
      await expect(openButton).toBeVisible()
      await expect(callbackInput).toBeVisible()
      await expect(callbackInput).toHaveAttribute('placeholder', LOOPBACK_PLACEHOLDER)
      await expect(callbackInput).toHaveValue('')
      await expect(submitButton).toBeVisible()
      await expect(submitButton).toBeDisabled()
      await expect(loginButton).toHaveCount(0)
      await expect(cancelButton).toBeVisible()

      await callbackInput.fill(NON_CALLBACK_URL)
      await expect(callbackInput).toHaveValue(NON_CALLBACK_URL)
      await expect(submitButton).toBeDisabled()
      await callbackInput.fill(LOOPBACK_URL)
      await expect(callbackInput).toHaveValue(LOOPBACK_URL)
      await expect(submitButton).toBeEnabled()

      await cancelButton.click()
      await expectCardResetAndTableUnchanged(rowTextBefore)
      await loginButton.click()
      await expect(callbackInput).toBeVisible()
      await expect(submitButton).toBeDisabled()
      try {
        const popupPromise = page.waitForEvent('popup', { timeout: 30_000 })
        await openButton.click()
        popup = await popupPromise
        await expect
          .poll(() => popup?.url() ?? '', { timeout: 30_000, intervals: [250] })
          .toContain('auth.openai.com')
      } finally {
        if (popup && !popup.isClosed()) await popup.close().catch(() => {})
      }
      popup = undefined
      await expect(cancelButton).toBeVisible()
      await cancelButton.click()
      await expectCardResetAndTableUnchanged(rowTextBefore)

      await page.keyboard.press('Escape')
      await expect(settingsDialog).toBeHidden()
    } finally {
      if (popup && !popup.isClosed()) await popup.close().catch(() => {})
      if (await settingsDialog.isVisible().catch(() => false)) {
        if (await cancelButton.isVisible().catch(() => false)) {
          await cancelButton.click().catch(() => {})
        }
        await page.keyboard.press('Escape').catch(() => {})
        await expect(settingsDialog)
          .toBeHidden()
          .catch(() => {})
      }
      await fakeControl({ delayMs: 0 }).catch(() => {})
    }
  })
})
