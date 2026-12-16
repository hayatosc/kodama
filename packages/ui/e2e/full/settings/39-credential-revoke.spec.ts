/**
 * Credential revoke (§8.2): the openai 失効 confirm lists the affected agents
 * (Memory agent、Kodama) and stays disabled until that list loads; confirming revokes the
 * credential (settings toast 失効させました, row gone, まだ登録されていません。), a send
 * attempted with no credential is refused before history placement (no pill, token kept
 * in the failed list with 再送/破棄）, and re-registering the seeded key recovers chat —
 * resending the failed token places it exactly once. Re-registering the seeded key is
 * mandatory in finally so later serial scenarios keep a working credential and the agent
 * stays active. Standalone under playwright.config.ts (KODAMA_E2E_SUITE=full) via e2e/boot.ts.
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
const TOKEN = 'REVOKED39TOKEN'
const REVOKE_HEADING = 'openai の認証情報を失効させますか？'
const AFFECTED_TEXT =
  'openai を使う次のエージェントは、認証情報を登録し直すまで応答できなくなります：Memory agent、Kodama。'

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

  test('Credential revoke: confirm lists affected agents, send refused pre-placement, re-register recovers', async () => {
    const settingsButton = page.getByRole('button', { name: '設定', exact: true })
    const settingsNav = page.getByRole('navigation', { name: '設定の項目' })
    // The settings dialog is identified by the settings nav it contains; hidden alertdialogs
    // may linger in the DOM, so alertdialog assertions use visibility, not detachment.
    const settingsDialog = page
      .locator('dialog')
      .filter({ has: page.locator('nav[aria-label="設定の項目"]') })
    const credentialsRegion = page.getByRole('region', { name: '登録済みの認証情報' })
    const emptyText = settingsDialog.getByText('まだ登録されていません。', { exact: true })
    const providerInput = settingsDialog.getByRole('textbox', { name: '提供元', exact: true })
    const secretInput = settingsDialog.getByRole('textbox', { name: 'キー', exact: true })
    // With no credential registered the submit reads 登録 (not API キーで置き換える).
    const registerButton = settingsDialog.getByRole('button', { name: '登録', exact: true })
    const openaiRow = credentialsRegion.getByRole('row').filter({ hasText: 'openai' })
    // The hidden revoke alertdialog sits inside the row and reuses the trigger name, so the
    // row trigger is the first 失効 match in DOM order.
    const revokeTrigger = openaiRow.getByRole('button', { name: '失効', exact: true }).first()
    const revokeDialog = page.getByRole('alertdialog').filter({ hasText: REVOKE_HEADING })
    const revokeConfirm = revokeDialog.getByRole('button', { name: '失効', exact: true })
    const revokeToast = settingsDialog.getByText('失効させました').first()
    // Repeated identical success toasts can both be visible in fast serial runs, so toast
    // text assertions always take .first() (never bare getByText uniqueness).
    const registerToast = settingsDialog.getByText('認証情報を登録しました').first()
    const composer = page.getByRole('textbox', { name: 'Kodamaにメッセージ', exact: true })
    const transcript = page.locator('[data-slot="transcript"]')
    const failedRegion = page.getByRole('region', { name: '送信に失敗したメッセージ' })
    const failedItem = failedRegion.getByRole('listitem').filter({ hasText: TOKEN })
    const resendButton = failedItem.getByRole('button', { name: '再送', exact: true })
    const discardButton = failedItem.getByRole('button', { name: '破棄', exact: true })
    let restored = false

    const expectSingleValidOpenaiRow = async (): Promise<void> => {
      await expect
        .poll(async () => openaiRow.count(), { timeout: 30_000, intervals: [250] })
        .toBe(1)
      await expect(openaiRow).toContainText('有効')
      await expect(openaiRow).toContainText('に登録')
    }
    const openCredentialsSection = async (): Promise<void> => {
      if (!(await settingsDialog.isVisible().catch(() => false))) {
        await settingsButton.click()
        await expect(settingsDialog).toBeVisible()
      }
      await settingsNav.getByRole('button', { name: '認証情報', exact: true }).click()
      await expect(credentialsRegion).toBeVisible()
    }
    const registerSeededKey = async (): Promise<void> => {
      await openCredentialsSection()
      // Wait for the loaded list before filling キー: after a revoke the loaded state is the
      // empty text; filling earlier races the panel re-render (boot.ts registerCredential).
      await expect(emptyText).toBeVisible()
      await expect(providerInput).toHaveValue('openai')
      await expect(registerButton).toBeDisabled()
      await secretInput.fill(SEEDED_KEY)
      await expect(registerButton).toBeEnabled()
      await registerButton.click()
      await expect(registerToast).toBeVisible()
      await expectSingleValidOpenaiRow()
      restored = true
      await expect(emptyText).toHaveCount(0)
      await expect(secretInput).toHaveValue('')
      // The secret is write-only (§10.7): it must not be rendered as page text.
      expect(await page.locator('body').innerText()).not.toContain(SEEDED_KEY)
    }

    try {
      // 1. Fresh seeded stack. In 認証情報 click the openai row's 失効 button; wait for the
      // dialog's affected-agent list to load (button disabled while loading, §8.2).
      await openCredentialsSection()
      await expect(openaiRow).toBeVisible()
      await expect(credentialsRegion.getByText('有効', { exact: true }).first()).toBeVisible()
      await revokeTrigger.click()
      await expect(revokeDialog).toBeVisible()
      await expect(revokeDialog.getByRole('heading', { name: REVOKE_HEADING })).toBeVisible()
      await expect(
        revokeDialog.getByRole('button', { name: 'キャンセル', exact: true }),
      ).toBeFocused()
      // The 失効 confirm stays disabled while the affected-agent list is loading; only
      // confirm once the exact list (Memory agent、Kodama) has rendered and it enables.
      await expect
        .poll(
          async () => {
            const text = (await revokeDialog.textContent()) ?? ''
            return text.includes('Memory agent、Kodama')
          },
          { timeout: 30_000, intervals: [250] },
        )
        .toBe(true)
      await expect(revokeDialog).toContainText(AFFECTED_TEXT)
      await expect(revokeDialog).toContainText('暗号化されたキーは削除され、元に戻せません。')
      await expect(revokeConfirm).toBeEnabled()

      // 2. Confirm 失効. Poll table, then close settings and try to send a unique token.
      await revokeConfirm.click()
      // Success toast in the settings toaster scope while the dialog is still open.
      await expect(revokeToast).toBeVisible()
      await expect
        .poll(async () => openaiRow.count(), { timeout: 30_000, intervals: [250] })
        .toBe(0)
      await expect(emptyText).toBeVisible()
      await expect(revokeDialog).toBeHidden()
      expect(await page.locator('body').innerText()).not.toContain(SEEDED_KEY)
      // Close settings with Escape before the chat-send attempt.
      await page.keyboard.press('Escape')
      await expect(settingsDialog).toBeHidden()
      await composer.fill(TOKEN)
      await composer.press('Enter')
      // Send with no credential is refused before history placement: the token-scoped
      // failed item (with 再送/破棄） is the visible affordance, and no pill is placed.
      await expect(failedItem).toBeVisible()
      await expect(failedRegion).toContainText('送信に失敗しました')
      await expect(resendButton).toBeVisible()
      await expect(discardButton).toBeVisible()
      await waitIdle(page)
      expect(await userPillCount(page, TOKEN)).toBe(0)
      await expect(composer).toHaveValue('')
      expect((await transcript.textContent()) ?? '').not.toContain('fake-answer[' + TOKEN + ']')

      // 3. Re-register the seeded fake key (no existing credential, so button is 登録）,
      // wait for 有効 row, resend/retype the token, waitIdle.
      await registerSeededKey()
      await page.keyboard.press('Escape')
      await expect(settingsDialog).toBeHidden()
      await resendButton.click()
      // Poll the pill before waitIdle: right after 再送 the run may not be visible yet, so
      // waitIdle alone could return on a false idle.
      await expect
        .poll(async () => userPillCount(page, TOKEN), { timeout: 30_000, intervals: [250] })
        .toBe(1)
      await waitIdle(page)
      expect(await userPillCount(page, TOKEN)).toBe(1)
      await expect
        .poll(
          async () => {
            const text = (await transcript.textContent()) ?? ''
            return text.split('fake-answer[' + TOKEN + ']').length - 1
          },
          { timeout: 30_000, intervals: [250] },
        )
        .toBe(1)
      await expect
        .poll(async () => failedItem.count(), { timeout: 30_000, intervals: [250] })
        .toBe(0)
      // The agent is left active (never paused): the named composer is enabled again.
      await expect(composer).toBeEnabled()
      expect(await page.locator('body').innerText()).not.toContain(SEEDED_KEY)

      // 4. Check failure conditions: revoked credential staying listed, affected-agents
      // list empty/wrong, token placed/answered while revoked, or re-registration not
      // restoring chat — covered by the assertions above.
    } finally {
      // Restore rule: always re-register the seeded key (and poll the 有効 row) if the main
      // flow did not already restore it, and discard any leftover failed token item, so a
      // failure above cannot poison later serial scenarios or leave the agent unusable.
      try {
        if (await revokeDialog.isVisible().catch(() => false)) {
          await page.keyboard.press('Escape').catch(() => {})
        }
        if (!restored) {
          await openCredentialsSection()
          await expect
            .poll(async () => (await openaiRow.count()) > 0 || (await emptyText.count()) > 0, {
              timeout: 30_000,
              intervals: [250],
            })
            .toBe(true)
          if ((await openaiRow.count()) === 0) {
            await registerSeededKey()
          } else {
            await expectSingleValidOpenaiRow()
            restored = true
          }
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
      try {
        if ((await failedItem.count()) > 0 && (await failedItem.isVisible().catch(() => false))) {
          await discardButton.click()
          await expect
            .poll(async () => failedItem.count(), { timeout: 30_000, intervals: [250] })
            .toBe(0)
        }
      } catch {
        // Best-effort cleanup only.
      }
      await fakeControl({ delayMs: 0 }).catch(() => {})
    }
  })
})
