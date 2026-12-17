import { expect, test, type Page } from '@playwright/test'
import {
  ensureWorkspace,
  fakeControl,
  waitIdle,
  waitTranscriptLoaded,
} from '../../../support/boot.ts'

const CHECK_LABELS = [
  '再ログインが必要な認証情報',
  '認証情報のないモデル',
  '停止した削除処理',
  '所有者のいない記憶',
  '未適用の設定',
]
const UNCHECKED_TEXT = 'まだチェックしていません'
const FINAL_CHECK_PREFIX = '最終チェック：'
const CLEAN_TEXT = '不整合は見つかりませんでした。'
const SUCCESS_TOAST = 'チェックしました'

test.describe.serial('§8.3 Usage, §8.4 Audit, §8.5 Consistency', () => {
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

  test('Consistency: unchecked state, 今すぐチェック run, clean result', async () => {
    const settingsButton = page.getByRole('button', { name: '設定', exact: true })
    const settingsNav = page.getByRole('navigation', { name: '設定の項目' })
    const settingsDialog = page
      .locator('dialog')
      .filter({ has: page.locator('nav[aria-label="設定の項目"]') })
    const checkButton = settingsDialog.getByRole('button', { name: '今すぐチェック', exact: true })
    const badges = settingsDialog.locator('[data-slot="badge"]')
    const dialogNotifications = settingsDialog.getByRole('region', { name: '通知' })
    const allToasters = page.locator('[data-slot="toaster"]')

    const panelState = async (): Promise<string> => {
      if ((await settingsDialog.getByText(UNCHECKED_TEXT, { exact: true }).count()) > 0) {
        return 'unchecked'
      }
      const dialogText = (await settingsDialog.textContent()) ?? ''
      if (dialogText.includes(FINAL_CHECK_PREFIX)) return 'checked'
      return 'loading'
    }

    try {
      await settingsButton.click()
      await expect(settingsDialog).toBeVisible()
      await settingsNav.getByRole('button', { name: '整合性', exact: true }).click()
      await expect(checkButton).toBeVisible()
      await expect.poll(panelState, { timeout: 30_000, intervals: [250] }).not.toBe('loading')
      const initiallyUnchecked = (await panelState()) === 'unchecked'
      if (initiallyUnchecked) {
        await expect(settingsDialog.getByText(UNCHECKED_TEXT, { exact: true })).toBeVisible()
      }
      await expect(checkButton).toBeEnabled()

      await expect(checkButton).toBeEnabled({ timeout: 30_000 })
      await checkButton.click()
      await expect
        .poll(
          async () => ((await settingsDialog.textContent()) ?? '').includes(FINAL_CHECK_PREFIX),
          { timeout: 60_000, intervals: [250] },
        )
        .toBe(true)
      await expect(checkButton).toBeEnabled({ timeout: 30_000 })
      await expect(dialogNotifications.getByText(SUCCESS_TOAST, { exact: true })).toBeVisible({
        timeout: 30_000,
      })
      await expect
        .poll(
          async () =>
            (await allToasters.allTextContents()).filter((text) => text.includes(SUCCESS_TOAST))
              .length,
          { timeout: 30_000, intervals: [250] },
        )
        .toBe(1)
      await expect
        .poll(async () => badges.count(), { timeout: 30_000, intervals: [250] })
        .toBe(CHECK_LABELS.length)
      const badgeTexts = (await badges.allTextContents()).map((text) =>
        text.replace(/\s+/g, ' ').trim(),
      )
      expect(badgeTexts).toHaveLength(CHECK_LABELS.length)
      const counts: (number | null)[] = []
      for (let index = 0; index < CHECK_LABELS.length; index += 1) {
        const label = CHECK_LABELS[index] ?? ''
        const text = badgeTexts[index] ?? ''
        expect(text.startsWith(label)).toBe(true)
        const rest = text.slice(label.length).trim()
        expect(/^\d+$/.test(rest) || rest === '不明').toBe(true)
        counts.push(rest === '不明' ? null : Number.parseInt(rest, 10))
      }
      const allZero = counts.every((count) => count === 0)
      if (allZero) {
        await expect(settingsDialog.getByText(CLEAN_TEXT, { exact: true })).toBeVisible()
        await expect(settingsDialog.getByRole('region', { name: '検出された不整合' })).toHaveCount(
          0,
        )
      }

      await page.keyboard.press('Escape')
      await expect(settingsDialog).toBeHidden()
    } finally {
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
