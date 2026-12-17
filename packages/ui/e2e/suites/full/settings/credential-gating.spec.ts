import { expect, test, type Page } from '@playwright/test'
import {
  ensureWorkspace,
  fakeControl,
  waitIdle,
  waitTranscriptLoaded,
} from '../../../support/boot.ts'

const PROBE_KEY = 'abcd1234'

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

  test('Credential registration gating: short/whitespace secret and provider pattern', async () => {
    const settingsButton = page.getByRole('button', { name: '設定', exact: true })
    const settingsNav = page.getByRole('navigation', { name: '設定の項目' })
    const settingsDialog = page
      .locator('dialog')
      .filter({ has: page.locator('nav[aria-label="設定の項目"]') })
    const credentialsRegion = page.getByRole('region', { name: '登録済みの認証情報' })
    const providerInput = settingsDialog.getByRole('textbox', { name: '提供元', exact: true })
    const secretInput = settingsDialog.getByRole('textbox', { name: 'キー', exact: true })
    const replaceButton = settingsDialog.getByRole('button', {
      name: 'API キーで置き換える',
      exact: true,
    })
    const registerButton = settingsDialog.getByRole('button', { name: '登録', exact: true })
    const openaiRow = credentialsRegion.getByRole('row').filter({ hasText: 'openai' })
    const providerValidity = async (): Promise<{
      valid: boolean
      patternMismatch: boolean
      formValid: boolean | null
    } | null> =>
      providerInput.evaluate((el) => {
        if (!(el instanceof HTMLInputElement)) return null
        return {
          valid: el.validity.valid,
          patternMismatch: el.validity.patternMismatch,
          formValid: el.form?.checkValidity() ?? null,
        }
      })

    try {
      await settingsButton.click()
      await expect(settingsDialog).toBeVisible()
      await settingsNav.getByRole('button', { name: '認証情報', exact: true }).click()
      await expect(credentialsRegion).toBeVisible()
      await expect(openaiRow).toBeVisible()
      await expect(credentialsRegion.getByText('有効', { exact: true }).first()).toBeVisible()
      await expect(
        settingsDialog.getByText(
          '認証情報は提供元ごとに 1 件だけ登録できます。API キーとサブスクリプションは併用できません。',
        ),
      ).toBeVisible()
      await expect(settingsDialog.getByText('API キーを登録', { exact: true })).toBeVisible()
      await expect(providerInput).toHaveValue('openai')
      await expect(replaceButton).toBeVisible()
      await expect(replaceButton).toBeDisabled()
      await expect(secretInput).toHaveValue('')

      await secretInput.fill('short')
      await expect(secretInput).toHaveValue('short')
      await expect(replaceButton).toBeDisabled()
      await secretInput.fill('    abcd')
      await expect(secretInput).toHaveValue('    abcd')
      await expect(replaceButton).toBeDisabled()
      await secretInput.fill(PROBE_KEY)
      await expect(replaceButton).toBeEnabled()
      await secretInput.fill('    ' + PROBE_KEY)
      await expect(replaceButton).toBeEnabled()
      await expect(providerInput).toHaveValue('openai')

      const rowTextBefore = (await openaiRow.textContent())?.trim()
      await expect
        .poll(
          async () => credentialsRegion.getByRole('row').filter({ hasText: 'openai' }).count(),
          {
            timeout: 30_000,
            intervals: [250],
          },
        )
        .toBe(1)
      await providerInput.fill('Bad_Provider')
      await secretInput.fill(PROBE_KEY)
      await expect(registerButton).toBeVisible()
      await expect(registerButton).toBeEnabled()
      await expect
        .poll(providerValidity, { timeout: 30_000, intervals: [250] })
        .toMatchObject({ valid: false, patternMismatch: true, formValid: false })
      await registerButton.click()
      await expect
        .poll(providerValidity, { timeout: 30_000, intervals: [250] })
        .toMatchObject({ valid: false, patternMismatch: true, formValid: false })
      await expect(page.getByRole('alertdialog').filter({ visible: true })).toHaveCount(0)
      await expect(settingsDialog.getByText('認証情報を登録しました')).toHaveCount(0)
      await expect(
        credentialsRegion.getByRole('row').filter({ hasText: 'Bad_Provider' }),
      ).toHaveCount(0)
      await expect
        .poll(
          async () => credentialsRegion.getByRole('row').filter({ hasText: 'openai' }).count(),
          {
            timeout: 30_000,
            intervals: [250],
          },
        )
        .toBe(1)
      expect((await openaiRow.textContent())?.trim()).toBe(rowTextBefore)
      await expect(openaiRow).toContainText('有効')
      expect(await settingsDialog.innerText()).not.toContain(PROBE_KEY)
    } finally {
      if (await settingsDialog.isVisible().catch(() => false)) {
        await providerInput.fill('openai').catch(() => {})
        await secretInput.fill('').catch(() => {})
        if (
          await page
            .getByRole('alertdialog')
            .filter({ visible: true })
            .count()
            .catch(() => 0)
        ) {
          await page.keyboard.press('Escape').catch(() => {})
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
