import { expect, test, type Page } from '@playwright/test'
import {
  ensureWorkspace,
  fakeControl,
  userPillCount,
  waitIdle,
  waitTranscriptLoaded,
} from '../../../support/boot.ts'

const SEEDED_KEY = 'sk-fake-e2e-key-0123456789'
const TOKEN = 'REVOKED39TOKEN'
const REVOKE_HEADING = 'OpenAI の認証情報を失効させますか？'
const AFFECTED_TEXT =
  'OpenAI を使う次のエージェントは、認証情報を登録し直すまで応答できなくなります：メモ鳥、Kodama。'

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
    const settingsDialog = page
      .locator('dialog')
      .filter({ has: page.locator('nav[aria-label="設定の項目"]') })
    const credentialsRegion = settingsDialog.getByRole('region', { name: '認証情報', exact: true })
    const emptyText = settingsDialog.getByText('まだ接続されていません', { exact: true })
    const providerInput = settingsDialog.locator('input[name="provider"]')
    const secretInput = settingsDialog.getByLabel('キー', { exact: true })
    const registerButton = settingsDialog.getByRole('button', { name: '登録', exact: true })
    const openaiRow = credentialsRegion
      .getByRole('row')
      .filter({ has: page.getByRole('button', { name: 'OpenAI', exact: true }) })
    const revokeTrigger = openaiRow.getByRole('button', { name: '失効', exact: true }).first()
    const revokeDialog = page.getByRole('alertdialog').filter({ hasText: REVOKE_HEADING })
    const revokeConfirm = revokeDialog.getByRole('button', { name: '失効', exact: true })
    const revokeToast = settingsDialog.getByText('失効させました').first()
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
      await expect(emptyText).toBeVisible()
      await settingsDialog
        .getByRole('article', { name: 'OpenAI', exact: true })
        .getByRole('button', { name: 'OpenAI の設定', exact: true })
        .click()
      await expect(providerInput).toHaveValue('openai')
      await expect(registerButton).toBeDisabled()
      await secretInput.fill(SEEDED_KEY)
      await expect(registerButton).toBeEnabled()
      await registerButton.click()
      await expect(registerToast).toBeVisible()
      restored = true
      await expect(secretInput).toHaveValue('')
      await settingsDialog
        .getByRole('button', { name: '認証情報の一覧へ戻る', exact: true })
        .click()
      await expect(credentialsRegion).toBeVisible()
      await expectSingleValidOpenaiRow()
      await expect(emptyText).toHaveCount(0)
      expect(await page.locator('body').innerText()).not.toContain(SEEDED_KEY)
    }

    try {
      await openCredentialsSection()
      await expect(openaiRow).toBeVisible()
      await expect(credentialsRegion.getByText('有効', { exact: true }).first()).toBeVisible()
      await revokeTrigger.click()
      await expect(revokeDialog).toBeVisible()
      await expect(revokeDialog.getByRole('heading', { name: REVOKE_HEADING })).toBeVisible()
      await expect(
        revokeDialog.getByRole('button', { name: 'キャンセル', exact: true }),
      ).toBeFocused()
      await expect
        .poll(
          async () => {
            const text = (await revokeDialog.textContent()) ?? ''
            return text.includes('メモ鳥、Kodama')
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
      await page.keyboard.press('Escape')
      await expect(settingsDialog).toBeHidden()
      await composer.fill(TOKEN)
      await composer.press('Enter')
      await expect(failedItem).toBeVisible()
      await expect(failedRegion).toContainText('送信に失敗しました')
      await expect(resendButton).toBeVisible()
      await expect(discardButton).toBeVisible()
      await waitIdle(page)
      expect(await userPillCount(page, TOKEN)).toBe(0)
      await expect(composer).toHaveValue('')
      expect((await transcript.textContent()) ?? '').not.toContain('fake-answer[' + TOKEN + ']')

      await registerSeededKey()
      await page.keyboard.press('Escape')
      await expect(settingsDialog).toBeHidden()
      await resendButton.click()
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
      await expect(composer).toBeEnabled()
      expect(await page.locator('body').innerText()).not.toContain(SEEDED_KEY)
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
      } catch {}
      await fakeControl({ delayMs: 0 }).catch(() => {})
    }
  })
})
