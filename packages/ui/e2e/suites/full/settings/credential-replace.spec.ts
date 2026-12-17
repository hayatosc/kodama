import { expect, test, type Page } from '@playwright/test'
import {
  ensureWorkspace,
  fakeControl,
  userPillCount,
  waitIdle,
  waitTranscriptLoaded,
} from '../../../support/boot.ts'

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
      await expect(secretInput).toHaveValue('')
      expect(await page.locator('body').innerText()).not.toContain(key)
    }
    const sendAndEchoOnce = async (token: string): Promise<void> => {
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

      await replaceDialog.getByRole('button', { name: '置き換える', exact: true }).click()
      await expect(successToast).toBeVisible()
      await expectSingleValidOpenaiRow()
      await expect(secretInput).toHaveValue('')
      expect(await page.locator('body').innerText()).not.toContain(PROBE_KEY)
      expect(await page.locator('body').innerText()).not.toContain(SEEDED_KEY)
      await page.keyboard.press('Escape')
      await expect(settingsDialog).toBeHidden()
      await sendAndEchoOnce(TOKEN)

      await openCredentials()
      await doReplace(SEEDED_KEY)
      restored = true
      await page.keyboard.press('Escape')
      await expect(settingsDialog).toBeHidden()
      await sendAndEchoOnce(RESTORE_TOKEN)
      expect(await page.locator('body').innerText()).not.toContain(PROBE_KEY)
    } finally {
      try {
        if (await replaceDialog.isVisible().catch(() => false)) {
          await page.keyboard.press('Escape').catch(() => {})
        }
        if (!restored) {
          await openCredentials()
          await doReplace(SEEDED_KEY)
          restored = true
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
