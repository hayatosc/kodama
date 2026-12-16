/**
 * Unusable-model callout via credential revoke (§7, replaces round-1 scenario 30 Part B):
 * catalog() filters models to ACTIVE-credential providers, so revoking the seeded openai
 * credential removes openai/gpt-6-luna from the catalog while Kodama's saved settings still
 * name it. The profile 詳細 tab then shows このモデルは現在選べません, tool policy selects
 * (current_time の方針） are disabled and tool switches are blocked, while the provider/model
 * pickers themselves still open. Generator probe (revoked): provider button stayed enabled
 * showing openai, the model button stayed enabled showing the raw saved id, and opening the
 * model picker showed the モデルを検索 combobox — NOT a disabled 選択してください placeholder,
 * so the picker-open claim is asserted directly. Revoke/restore follows the scenario 39
 * technique (wait for the affected-agents list, settings-scoped toasts via .first()). The
 * seeded credential is ALWAYS restored in finally (re-register, poll the 有効 row, verify a
 * chat token echoes once with pill-before-waitIdle) so the stack is never left credential-less.
 * Standalone under playwright.config.ts (KODAMA_E2E_SUITE=full) via e2e/boot.ts.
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
const TOKEN = 'UNUSABLE69TOKEN'
const RESTORE_TOKEN = 'RESTORE69TOKEN'
const REVOKE_HEADING = 'openai の認証情報を失効させますか？'
const AFFECTED_TEXT =
  'openai を使う次のエージェントは、認証情報を登録し直すまで応答できなくなります：Memory agent、Kodama。'
const CALLOUT = 'このモデルは現在選べません'
const CALLOUT_DETAIL = '別のモデルを選ぶまで、ツールは変更できません。'

test.describe.serial('§7 Profile panel (detail/memory/tools)', () => {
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

  test('Unusable-model callout via credential revoke (replaces scenario 30 Part B)', async () => {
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
    // Settings-scoped toasts: identical success toasts may overlap, so always take .first().
    const revokeToast = settingsDialog.getByText('失効させました').first()
    const registerToast = settingsDialog.getByText('認証情報を登録しました').first()
    const composer = page.getByRole('textbox', { name: 'Kodamaにメッセージ', exact: true })
    const transcript = page.locator('[data-slot="transcript"]')
    const panel = page.getByRole('complementary', { name: 'エージェントの詳細' })
    const detailsTab = panel
      .getByRole('tablist', { name: '表示する内容' })
      .getByRole('tab', { name: '詳細' })
    const toolsTab = panel
      .getByRole('tablist', { name: '表示する内容' })
      .getByRole('tab', { name: 'ツール' })
    const toolsPanel = panel.getByRole('tabpanel', { name: 'ツール' })
    const providerButton = panel.getByRole('button', { name: /^プロバイダー / })
    const modelButton = panel.getByRole('button', { name: /^モデル / })
    const modelSearch = page.getByRole('combobox', { name: 'モデルを検索' })
    const currentSelect = toolsPanel.getByRole('combobox', {
      name: 'current_time の方針',
      exact: true,
    })
    const currentSwitch = toolsPanel.getByRole('switch', { name: 'current_time', exact: true })
    let restored = false
    let echoVerified = false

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
      expect(await page.locator('body').innerText()).not.toContain(SEEDED_KEY)
    }
    const revokeSeededCredential = async (): Promise<void> => {
      await openCredentialsSection()
      await expect(openaiRow).toBeVisible()
      await expect(credentialsRegion.getByText('有効', { exact: true }).first()).toBeVisible()
      await revokeTrigger.click()
      await expect(revokeDialog).toBeVisible()
      await expect(revokeDialog.getByRole('heading', { name: REVOKE_HEADING })).toBeVisible()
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
      await revokeConfirm.click()
      // Success toast in the settings toaster scope while the dialog is still open.
      await expect(revokeToast).toBeVisible()
      await expect
        .poll(async () => openaiRow.count(), { timeout: 30_000, intervals: [250] })
        .toBe(0)
      await expect(emptyText).toBeVisible()
      await expect(revokeDialog).toBeHidden()
      expect(await page.locator('body').innerText()).not.toContain(SEEDED_KEY)
    }
    const sendAndVerifyEcho = async (token: string): Promise<void> => {
      await composer.fill(token)
      await composer.press('Enter')
      // Poll the pill before waitIdle: right after send the run may not be visible yet, so
      // waitIdle alone could return on a false idle.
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
      // 1. Fresh seeded stack, モデル GPT-6 Luna applied (poll enabled, D10). Revoke openai: 設定 > 認証情報 > 失効, confirm (dialog lists affected agents), poll row gone + toast '失効させました' (scenario 39 flow). Restore-in-finally mandatory.
      await expect(panel).toBeVisible()
      await detailsTab.click()
      await expect(detailsTab).toHaveAttribute('aria-selected', 'true')
      // Capture the applied model dynamically BEFORE revoke: serial runs may have switched it.
      // Picker buttons are transiently disabled right after load (D10), so poll enabled first.
      await expect(modelButton).toBeEnabled({ timeout: 30_000 })
      await expect
        .poll(async () => ((await modelButton.textContent().catch(() => '')) ?? '').trim(), {
          timeout: 30_000,
          intervals: [250],
        })
        .not.toContain('選択してください')
      const modelTextBefore = ((await modelButton.textContent()) ?? '').trim()
      const modelNameBefore = modelTextBefore.replace(/^モデル\s+/, '').trim()
      expect(modelNameBefore).not.toBe('')
      await revokeSeededCredential()
      // Close settings with Escape before inspecting the profile panel.
      await page.keyboard.press('Escape')
      await expect(settingsDialog).toBeHidden()

      // 2. While revoked open 詳細 + ツール tabs, sample pickers/controls. Restore immediately: fill seeded key sk-fake-e2e-key-0123456789, click 登録, poll 有効 + '認証情報を登録しました', reopen profile, send chat token.
      await expect(panel.getByText(CALLOUT, { exact: true })).toBeVisible({ timeout: 30_000 })
      await expect(panel.getByText(CALLOUT_DETAIL, { exact: true })).toBeVisible()
      // Pickers still work while tool edits are blocked: both picker buttons stay enabled and
      // the model picker opens its search box. Generator-observed revoked display shows the
      // raw saved model id (not a disabled 選択してください placeholder), so no placeholder
      // claim is pinned here; the picker-open behaviour is what is asserted.
      await expect(providerButton).toBeEnabled({ timeout: 30_000 })
      await expect(modelButton).toBeEnabled({ timeout: 30_000 })
      await modelButton.click()
      await expect(modelSearch).toBeVisible({ timeout: 30_000 })
      await page.keyboard.press('Escape')
      await expect(modelSearch).toBeHidden()
      // Tool edits blocked under the callout (modelUnavailable): current_time select and
      // switch are both disabled in the ツール tab.
      await toolsTab.click()
      await expect(toolsTab).toHaveAttribute('aria-selected', 'true')
      await expect(currentSelect).toBeDisabled()
      await expect(currentSwitch).toBeDisabled()
      // Restore immediately (also in finally): re-register the seeded key and poll the 有効 row.
      await registerSeededKey()
      await page.keyboard.press('Escape')
      await expect(settingsDialog).toBeHidden()
      // After restore: callout gone, tool select enabled again, captured model name back.
      await expect(panel.getByText(CALLOUT, { exact: true })).toHaveCount(0, { timeout: 30_000 })
      await expect(currentSelect).toBeEnabled()
      await expect(currentSwitch).toBeEnabled()
      await detailsTab.click()
      await expect(detailsTab).toHaveAttribute('aria-selected', 'true')
      await expect
        .poll(async () => ((await modelButton.textContent().catch(() => '')) ?? '').trim(), {
          timeout: 30_000,
          intervals: [250],
        })
        .toContain(modelNameBefore)
      // Chat echoes exactly once after restore (pill polled before waitIdle).
      await sendAndVerifyEcho(TOKEN)
      echoVerified = true
      await expect(composer).toBeEnabled()
      expect(await page.locator('body').innerText()).not.toContain(SEEDED_KEY)

      // 3. Check failure conditions: callout absent while revoked, tools editable under it, or credential left revoked — covered by the callout/disabled/enabled assertions above and the restore-in-finally below.
      await expect(panel.getByText(CALLOUT, { exact: true })).toHaveCount(0)
    } finally {
      // CRITICAL RESTORE RULE: always re-register the seeded key (poll the 有効 row) if the
      // main flow did not already restore it, and verify a chat token echoes once
      // (pill-before-waitIdle) if the main flow never got there — never leave the stack
      // credential-less, even on failure. Best-effort so the original failure stays the signal.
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
      try {
        if (!echoVerified && restored) {
          if (await settingsDialog.isVisible().catch(() => false)) {
            await page.keyboard.press('Escape').catch(() => {})
            await expect(settingsDialog)
              .toBeHidden()
              .catch(() => {})
          }
          await sendAndVerifyEcho(RESTORE_TOKEN)
          echoVerified = true
        }
      } catch {
        // Best-effort echo verification only.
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
