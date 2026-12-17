/**
 * Credential registration gating (§8.2): the API-key submit starts disabled because a
 * credential already exists, stays disabled below 8 trimmed secret characters (short and
 * whitespace-padded keys), enables at 8+ trimmed characters, and a pattern-violating
 * provider is stopped by native form validation with no confirm dialog, no success toast,
 * and the seeded openai row unchanged. Secrets are write-only (§10.7): only row
 * status/metadata are asserted and the probe key never appears in page text. Standalone
 * under playwright.config.ts (KODAMA_E2E_SUITE=full) via e2e/boot.ts.
 *
 * @module
 */
import { expect, test, type Page } from '@playwright/test'
import { ensureWorkspace, fakeControl, waitIdle, waitTranscriptLoaded } from '../../boot.ts'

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
    // The settings dialog is identified by the settings nav it contains; hidden alertdialogs
    // may linger in the DOM, so alertdialog assertions use visibility, not detachment.
    const settingsDialog = page
      .locator('dialog')
      .filter({ has: page.locator('nav[aria-label="設定の項目"]') })
    const credentialsRegion = page.getByRole('region', { name: '登録済みの認証情報' })
    const providerField = settingsDialog.locator('input[name="provider"]')
    const secretInput = settingsDialog.getByRole('textbox', { name: 'キー', exact: true })
    // The submit label depends on whether the typed provider already has a credential.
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
      settingsDialog.getByRole('textbox', { name: '提供元', exact: true }).evaluate((el) => {
        if (!(el instanceof HTMLInputElement)) return null
        return {
          valid: el.validity.valid,
          patternMismatch: el.validity.patternMismatch,
          formValid: el.form?.checkValidity() ?? null,
        }
      })

    try {
      // 1. Fresh seeded stack. Open 設定 → 認証情報. Wait until the credential table/list has
      // loaded (row openai / 有効 visible, planning probe) before filling — boot.ts
      // registerCredential warns filling earlier races panel re-render (§8.2).
      await settingsButton.click()
      await expect(settingsDialog).toBeVisible()
      await settingsNav.getByRole('button', { name: '認証情報', exact: true }).click()
      await expect(credentialsRegion).toBeVisible()
      // Wait for the loaded list (seeded openai row, status 有効) before filling キー.
      await expect(openaiRow).toBeVisible()
      await expect(credentialsRegion.getByText('有効', { exact: true }).first()).toBeVisible()
      await expect(
        settingsDialog.getByText(
          '認証情報は提供元ごとに 1 件だけ登録できます。API キーとサブスクリプションは併用できません。',
        ),
      ).toBeVisible()
      await expect(settingsDialog.getByText('API キーを登録', { exact: true })).toBeVisible()
      await expect(providerField).toHaveValue('openai')
      // Since a credential exists the submit button reads API キーで置き換える and starts disabled.
      await expect(replaceButton).toBeVisible()
      await expect(replaceButton).toBeDisabled()
      await expect(secretInput).toHaveValue('')

      // 2. Fill キー with short (5 chars), then with spaces+abcd (trimmed 4), then with a
      // valid-length probe key; restore provider openai and clear the key afterwards.
      await secretInput.fill('short')
      await expect(secretInput).toHaveValue('short')
      await expect(replaceButton).toBeDisabled()
      await secretInput.fill('    abcd')
      await expect(secretInput).toHaveValue('    abcd')
      await expect(replaceButton).toBeDisabled()
      await secretInput.fill(PROBE_KEY)
      await expect(replaceButton).toBeEnabled()
      // Trimmed length is what counts: a padded 8-char probe also enables the submit.
      await secretInput.fill('    ' + PROBE_KEY)
      await expect(replaceButton).toBeEnabled()
      await expect(providerField).toHaveValue('openai')

      // 3. Set 提供元 to a pattern-violating value (e.g. Bad_Provider), fill a ≥8-char key,
      // click submit.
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
      await settingsDialog.getByText('カタログにない提供元').click()
      const providerInput = settingsDialog.getByRole('textbox', { name: '提供元', exact: true })
      await providerInput.fill('Bad_Provider')
      await secretInput.fill(PROBE_KEY)
      // No credential exists for Bad_Provider, so the submit reads 登録; it is enabled by the
      // secret length but native pattern validation must stop the submission.
      await expect(registerButton).toBeVisible()
      await expect(registerButton).toBeEnabled()
      await expect
        .poll(providerValidity, { timeout: 30_000, intervals: [250] })
        .toMatchObject({ valid: false, patternMismatch: true, formValid: false })
      await registerButton.click()
      // Native form validation stops submission: no alertdialog, no toast, table unchanged.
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
      // The probe secret is write-only (§10.7): it must not be rendered as page text.
      expect(await settingsDialog.innerText()).not.toContain(PROBE_KEY)

      // 4. Check failure conditions: short/whitespace-trimmed keys enabling submit,
      // pattern-violating provider creating/replacing a credential or showing a success
      // toast, or the seeded openai row changing — covered by the assertions above.
    } finally {
      // Restore provider openai and clear the key, cancel any stray confirm, and close
      // settings with Escape so later serial tests start clean.
      if (await settingsDialog.isVisible().catch(() => false)) {
        await settingsDialog
          .getByRole('textbox', { name: '提供元', exact: true })
          .fill('openai')
          .catch(() => {})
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
