import { expect, test, type Page } from '@playwright/test'
import {
  ensureWorkspace,
  fakeControl,
  waitIdle,
  waitTranscriptLoaded,
} from '../../../support/boot.ts'

const GROUP_BY_OPTIONS = ['日ごと', 'エージェントごと', '認証情報ごと', 'モデルごと']
const COLUMN_HEADERS = [
  '区分',
  '呼び出し',
  '失敗',
  'トークン',
  '従量課金（カタログ価格）',
  'サブスクリプション（API 料金換算の参考値）',
  '不明',
]
const INCOMPLETE_TITLE = '集計が完了していません'
const INCOMPLETE_DETAIL_FRAGMENT = 'のエージェントは未集計か、集計が古いままです'
const EMPTY_TEXT = 'この期間の使用量はまだ集計されていません。'
const INVALID_TITLE = '期間が正しくありません'
const INVALID_DETAIL = '期間は 1〜366 日の範囲で、終了日を開始日より後にしてください。'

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

  test('Usage: defaults, incomplete-not-zero, invalid range hides table', async () => {
    const settingsButton = page.getByRole('button', { name: '設定', exact: true })
    const settingsNav = page.getByRole('navigation', { name: '設定の項目' })
    const settingsDialog = page
      .locator('dialog')
      .filter({ has: page.locator('nav[aria-label="設定の項目"]') })
    const startInput = settingsDialog.getByRole('textbox', { name: '開始日（UTC）', exact: true })
    const endInput = settingsDialog.getByRole('textbox', {
      name: '終了日（UTC、この日を含まない）',
      exact: true,
    })
    const groupBySelect = settingsDialog.getByRole('combobox', { name: '集計単位', exact: true })
    const usageRegion = page.getByRole('region', { name: '使用量の集計' })
    let defaultStart = ''

    const expectUsageTableVisible = async (): Promise<void> => {
      await expect(usageRegion).toBeVisible()
      let usageState = ''
      await expect
        .poll(
          async () => {
            if (
              await settingsDialog
                .getByText(INCOMPLETE_TITLE, { exact: true })
                .first()
                .isVisible()
                .catch(() => false)
            ) {
              usageState = 'incomplete'
            } else if ((await usageRegion.locator('tbody tr').count()) > 0) {
              usageState = 'populated'
            } else if (
              await settingsDialog
                .getByText(EMPTY_TEXT, { exact: true })
                .isVisible()
                .catch(() => false)
            ) {
              usageState = 'empty'
            } else if (
              await settingsDialog
                .getByText('この期間の使用量はありません。', { exact: true })
                .isVisible()
                .catch(() => false)
            ) {
              usageState = 'empty'
            }
            return usageState
          },
          { timeout: 30_000, intervals: [250] },
        )
        .not.toBe('')
      if (usageState === 'incomplete') {
        await expect(settingsDialog.getByText(INCOMPLETE_DETAIL_FRAGMENT).first()).toBeVisible()
      }
      const headers = (await usageRegion.getByRole('columnheader').allTextContents()).map((text) =>
        text.trim(),
      )
      expect(headers).toEqual(COLUMN_HEADERS)
      if (usageState === 'empty') {
        await expect
          .poll(async () => usageRegion.locator('tbody tr').count(), {
            timeout: 30_000,
            intervals: [250],
          })
          .toBe(0)
      }
    }

    try {
      await settingsButton.click()
      await expect(settingsDialog).toBeVisible()
      await settingsNav.getByRole('button', { name: '使用量', exact: true }).click()
      await expect(startInput).toBeVisible()
      await expect(endInput).toBeVisible()
      await expect(groupBySelect).toBeVisible()
      await expect
        .poll(
          async () =>
            (await startInput.inputValue()) !== '' && (await endInput.inputValue()) !== '',
          { timeout: 30_000, intervals: [250] },
        )
        .toBe(true)
      defaultStart = await startInput.inputValue()
      const defaultEnd = await endInput.inputValue()
      const spanDays =
        (Date.parse(defaultEnd + 'T00:00:00Z') - Date.parse(defaultStart + 'T00:00:00Z')) /
        86_400_000
      expect(spanDays).toBe(30)
      const optionTexts = (await groupBySelect.locator('option').allTextContents()).map((text) =>
        text.trim(),
      )
      expect(optionTexts).toEqual(GROUP_BY_OPTIONS)
      await expect(groupBySelect.locator('option:checked')).toContainText('日ごと')
      await expect(settingsDialog.getByRole('button', { name: '適用', exact: true })).toHaveCount(0)

      await expectUsageTableVisible()

      await startInput.fill(defaultEnd)
      await expect(startInput).toHaveValue(defaultEnd)
      await expect(settingsDialog.getByText(INVALID_TITLE, { exact: true }).first()).toBeVisible()
      await expect(settingsDialog.getByText(INVALID_DETAIL, { exact: true })).toBeVisible()
      await expect(usageRegion).toHaveCount(0)
      await expect(settingsDialog.getByText(INCOMPLETE_TITLE, { exact: true })).toHaveCount(0)
      await expect(settingsDialog.getByText(EMPTY_TEXT, { exact: true })).toHaveCount(0)
      await startInput.fill(defaultStart)
      await expect(startInput).toHaveValue(defaultStart)
      await expectUsageTableVisible()
      await expect(settingsDialog.getByText(INVALID_TITLE, { exact: true })).toHaveCount(0)

      await page.keyboard.press('Escape')
      await expect(settingsDialog).toBeHidden()
    } finally {
      if (await settingsDialog.isVisible().catch(() => false)) {
        if (defaultStart) await startInput.fill(defaultStart).catch(() => {})
        await page.keyboard.press('Escape').catch(() => {})
        await expect(settingsDialog)
          .toBeHidden()
          .catch(() => {})
      }
      await fakeControl({ delayMs: 0 }).catch(() => {})
    }
  })
})
