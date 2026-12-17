import { expect, test, type Page } from '@playwright/test'
import {
  ensureWorkspace,
  fakeControl,
  userPillCount,
  waitIdle,
  waitTranscriptLoaded,
} from '../../../support/boot.ts'

const SEEDED_KEY = 'sk-fake-e2e-key-0123456789'
const TOKEN = 'UNUSABLE69TOKEN'
const RESTORE_TOKEN = 'RESTORE69TOKEN'
const REVOKE_HEADING = 'openai の認証情報を失効させますか？'
const AFFECTED_TEXT =
  'openai を使う次のエージェントは、認証情報を登録し直すまで応答できなくなります：Memory agent、Kodama。'
const CALLOUT = 'このモデルは現在選べません'
const CALLOUT_DETAIL = '別のモデルを選ぶまで、機能は変更できません。'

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
    const settingsDialog = page
      .locator('dialog')
      .filter({ has: page.locator('nav[aria-label="設定の項目"]') })
    const credentialsRegion = page.getByRole('region', { name: '登録済みの認証情報' })
    const emptyText = settingsDialog.getByText('まだ登録されていません。', { exact: true })
    const providerInput = settingsDialog.getByRole('textbox', { name: '提供元', exact: true })
    const secretInput = settingsDialog.getByRole('textbox', { name: 'キー', exact: true })
    const registerButton = settingsDialog.getByRole('button', { name: '登録', exact: true })
    const openaiRow = credentialsRegion.getByRole('row').filter({ hasText: 'openai' })
    const revokeTrigger = openaiRow.getByRole('button', { name: '失効', exact: true }).first()
    const revokeDialog = page.getByRole('alertdialog').filter({ hasText: REVOKE_HEADING })
    const revokeConfirm = revokeDialog.getByRole('button', { name: '失効', exact: true })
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
      .getByRole('tab', { name: 'できること' })
    const toolsPanel = panel.getByRole('tabpanel', { name: 'できること' })
    const providerButton = panel.getByRole('button', { name: /^プロバイダー / })
    const modelButton = panel.getByRole('button', { name: /^モデル / })
    const modelSearch = page.getByRole('combobox', { name: 'モデルを検索' })
    const currentSelect = toolsPanel.getByRole('radio', {
      name: '重要な操作のみ確認する',
      exact: true,
    })
    const currentSwitch = toolsPanel.getByRole('switch', { name: 'コードの実行', exact: true })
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
      await expect(panel).toBeVisible()
      await detailsTab.click()
      await expect(detailsTab).toHaveAttribute('aria-selected', 'true')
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
      await page.keyboard.press('Escape')
      await expect(settingsDialog).toBeHidden()

      await expect(panel.getByText(CALLOUT, { exact: true })).toBeVisible({ timeout: 30_000 })
      await expect(panel.getByText(CALLOUT_DETAIL, { exact: true })).toBeVisible()
      await expect(providerButton).toBeEnabled({ timeout: 30_000 })
      await expect(modelButton).toBeEnabled({ timeout: 30_000 })
      await modelButton.click()
      await expect(modelSearch).toBeVisible({ timeout: 30_000 })
      await page.keyboard.press('Escape')
      await expect(modelSearch).toBeHidden()
      await toolsTab.click()
      await expect(toolsTab).toHaveAttribute('aria-selected', 'true')
      await expect(currentSelect).toBeDisabled()
      await expect(currentSwitch).toBeDisabled()
      await registerSeededKey()
      await page.keyboard.press('Escape')
      await expect(settingsDialog).toBeHidden()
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
      await sendAndVerifyEcho(TOKEN)
      echoVerified = true
      await expect(composer).toBeEnabled()
      expect(await page.locator('body').innerText()).not.toContain(SEEDED_KEY)

      await expect(panel.getByText(CALLOUT, { exact: true })).toHaveCount(0)
    } finally {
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
      } catch {}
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
      } catch {}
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
