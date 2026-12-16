/**
 * Credential replace happy path (§8.2): filling a replacement probe key and submitting
 * opens the replace alertdialog (キャンセル focused); confirming with 置き換える leaves
 * exactly one 有効 openai row and a settings success toast, the secret is cleared and
 * never rendered (§10.7), and chat still echoes once because the fake provider ignores
 * key material. The seeded key is then restored through the same confirm flow so later
 * serial scenarios keep a working credential. Standalone under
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

const SEEDED_KEY = 'sk-fake-e2e-key-0123456789'
const PROBE_KEY = 'sk-probe38-replace-987654321'
const TOKEN = 'CRED38TOKEN'
const RESTORE_TOKEN = 'CRED38RESTORE'
const REPLACE_HEADING = 'openai の認証情報を置き換えますか？'
const REPLACE_BODY =
  'この提供元を使うすべてのエージェントが新しい認証情報に切り替わります。古い認証情報は削除され、元に戻せません。'

test.describe.serial('§8 Settings dialog, agents lifecycle and §8.2 credentials', () => {
  let page: Page

  test.beforeAll(async ({ browser }) => {
    test.setTimeout(600_000)
    page = await browser.newPage()
    await page.setViewportSize({ width: 1280, height: 800 })
    await ensureWorkspace(page, SEEDED_KEY)
    await waitTranscriptLoaded(page)
    await waitIdle(page)
    await fakeControl({ delayMs: 0 })
  })

  test.afterAll(async () => {
    await page.close()
  })

  test('Credential replace happy path (confirm) and restore seeded key', async () => {
    const settingsButton = page.getByRole('button', { name: '設定', exact: true })
    const settingsNav = page.getByRole('navigation', { name: '設定の項目' })
    // The settings dialog is identified by the settings nav it contains; hidden alertdialogs
    // may linger in the DOM, so alertdialog assertions use visibility, not detachment.
    const settingsDialog = page
      .locator('dialog')
      .filter({ has: page.locator('nav[aria-label="設定の項目"]') })
    const credentialsRegion = page.getByRole('region', { name: '登録済みの認証情報' })
    const secretInput = settingsDialog.getByRole('textbox', { name: 'キー', exact: true })
    const replaceButton = settingsDialog.getByRole('button', {
      name: 'API キーで置き換える',
      exact: true,
    })
    const openaiRow = credentialsRegion.getByRole('row').filter({ hasText: 'openai' })
    const replaceDialog = page.getByRole('alertdialog').filter({ hasText: REPLACE_HEADING })
    const transcript = page.locator('[data-slot="transcript"]')
    const composer = page.getByRole('textbox', { name: 'Kodamaにメッセージ', exact: true })
    // Repeated identical success toasts can both be visible in fast serial runs, so toast
    // text assertions always take .first() (never bare getByText uniqueness).
    const successToast = settingsDialog.getByText('認証情報を登録しました').first()
    let restored = false

    const expectSingleValidOpenaiRow = async (): Promise<void> => {
      await expect
        .poll(async () => openaiRow.count(), { timeout: 30_000, intervals: [250] })
        .toBe(1)
      await expect(openaiRow).toContainText('有効')
      await expect(openaiRow).toContainText('に登録')
    }
    const openCredentials = async (): Promise<void> => {
      if (!(await settingsDialog.isVisible().catch(() => false))) {
        await settingsButton.click()
        await expect(settingsDialog).toBeVisible()
      }
      await settingsNav.getByRole('button', { name: '認証情報', exact: true }).click()
      await expect(credentialsRegion).toBeVisible()
      // Wait for the loaded list (seeded openai row, status 有効) before filling キー.
      await expect(openaiRow).toBeVisible()
      await expect(credentialsRegion.getByText('有効', { exact: true }).first()).toBeVisible()
    }
    const doReplace = async (key: string): Promise<void> => {
      await secretInput.fill(key)
      await expect(replaceButton).toBeEnabled()
      await replaceButton.click()
      await expect(replaceDialog).toBeVisible()
      await expect(replaceDialog.getByRole('heading', { name: REPLACE_HEADING })).toBeVisible()
      await expect(replaceDialog).toContainText(REPLACE_BODY)
      const cancelButton = replaceDialog.getByRole('button', { name: 'キャンセル', exact: true })
      await expect(cancelButton).toBeFocused()
      await expect
        .poll(
          async () =>
            page.evaluate(() => {
              const el = document.activeElement
              return el instanceof HTMLElement ? (el.textContent ?? '').trim() : ''
            }),
          { timeout: 30_000, intervals: [250] },
        )
        .toBe('キャンセル')
      await replaceDialog.getByRole('button', { name: '置き換える', exact: true }).click()
      await expect(successToast).toBeVisible()
      await expectSingleValidOpenaiRow()
      // A confirmed registration clears the form; the secret is write-only (§10.7).
      await expect(secretInput).toHaveValue('')
      expect(await page.locator('body').innerText()).not.toContain(key)
    }
    const sendAndEchoOnce = async (token: string): Promise<void> => {
      await composer.fill(token)
      await composer.press('Enter')
      // Poll the pill before waitIdle: right after Enter the run may not be visible yet,
      // so waitIdle alone could return on a false idle.
      await expect
        .poll(async () => userPillCount(page, token), { timeout: 30_000, intervals: [250] })
        .toBe(1)
      await waitIdle(page)
      expect(await userPillCount(page, token)).toBe(1)
      await expect
        .poll(
          async () => {
            const text = (await transcript.textContent()) ?? ''
            return text.split('fake-answer[' + token + ']').length - 1
          },
          { timeout: 30_000, intervals: [250] },
        )
        .toBe(1)
    }

    try {
      // 1. Fresh seeded stack. In 認証情報， fill キー with a ≥8-char replacement probe key,
      // click API キーで置き換える.
      await openCredentials()
      await secretInput.fill(PROBE_KEY)
      await expect(replaceButton).toBeEnabled()
      await replaceButton.click()
      await expect(replaceDialog).toBeVisible()
      await expect(replaceDialog.getByRole('heading', { name: REPLACE_HEADING })).toBeVisible()
      await expect(replaceDialog).toContainText(REPLACE_BODY)
      await expect(replaceDialog).toContainText('API キーを失効させます')
      const cancelButton = replaceDialog.getByRole('button', { name: 'キャンセル', exact: true })
      await expect(cancelButton).toBeFocused()

      // 2. Click 置き換える. Poll for table state. Then send a chat token and waitIdle.
      await replaceDialog.getByRole('button', { name: '置き換える', exact: true }).click()
      await expect(successToast).toBeVisible()
      await expectSingleValidOpenaiRow()
      await expect(secretInput).toHaveValue('')
      // Secrets are never rendered (§10.7): the probe key must not appear in page text.
      expect(await page.locator('body').innerText()).not.toContain(PROBE_KEY)
      expect(await page.locator('body').innerText()).not.toContain(SEEDED_KEY)
      // Close settings with Escape before the chat-send assertions.
      await page.keyboard.press('Escape')
      await expect(settingsDialog).toBeHidden()
      // Chat still echoes because the fake provider ignores key material (§1) — assert the
      // echo, not key validity. The pill is polled before waitIdle (false-idle guard).
      await sendAndEchoOnce(TOKEN)

      // 3. Replace back with the seeded fake key sk-fake-e2e-key-0123456789 (same confirm
      // flow) in finally, so later serial scenarios keep a working credential.
      await openCredentials()
      await doReplace(SEEDED_KEY)
      restored = true
      await page.keyboard.press('Escape')
      await expect(settingsDialog).toBeHidden()
      await sendAndEchoOnce(RESTORE_TOKEN)
      expect(await page.locator('body').innerText()).not.toContain(PROBE_KEY)

      // 4. Check failure conditions: two openai rows coexisting, old row remaining after
      // confirm, secret text appearing anywhere in the page, or chat breaking after
      // replace/restore — covered by the assertions above.
    } finally {
      // Restore rule: always replace back to the seeded key if the main flow did not
      // already restore it, so a failure above cannot poison later serial scenarios.
      try {
        if (await replaceDialog.isVisible().catch(() => false)) {
          await page.keyboard.press('Escape').catch(() => {})
        }
        if (!restored) {
          await openCredentials()
          await doReplace(SEEDED_KEY)
          restored = true
        }
      } catch {
        // Best-effort restore only: swallow here so the original failure stays the signal.
      }
      if (await settingsDialog.isVisible().catch(() => false)) {
        await page.keyboard.press('Escape').catch(() => {})
        await expect(settingsDialog)
          .toBeHidden()
          .catch(() => {})
      }
      await fakeControl({ delayMs: 0 }).catch(() => {})
    }
  })
})
