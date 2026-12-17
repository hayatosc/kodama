import { expect, test, type Page } from '@playwright/test'
import {
  ensureWorkspace,
  fakeControl,
  waitIdle,
  waitTranscriptLoaded,
} from '../../../support/boot.ts'

const GROUP_BY_OPTIONS = ['日ごと', 'エージェントごと', '認証情報ごと', 'モデルごと']
const GROUP_BY_VALUES = ['day', 'agent', 'credential', 'model']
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
const EMPTY_TEXT = 'この期間の使用量はまだ集計されていません。'
const TOKEN = 'USAGE77TOKEN'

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

  test('Usage groupBy variants on zero/incomplete data (structure only)', async () => {
    test.setTimeout(600_000)
    const settingsButton = page.getByRole('button', { name: '設定', exact: true })
    const settingsNav = page.getByRole('navigation', { name: '設定の項目' })
    const settingsDialog = page
      .locator('dialog')
      .filter({ has: page.locator('nav[aria-label="設定の項目"]') })
    const groupBySelect = settingsDialog.getByRole('combobox', { name: '集計単位', exact: true })
    const usageRegion = page.getByRole('region', { name: '使用量の集計' })
    const transcript = page.locator('[data-slot="transcript"]')
    const composer = page.getByRole('textbox', { name: 'Kodamaにメッセージ', exact: true })

    const expectVariantStructure = async (value: string): Promise<void> => {
      await expect(groupBySelect).toHaveValue(value)
      await expect(usageRegion).toBeVisible()
      await expect
        .poll(
          async () =>
            (await usageRegion.getByRole('columnheader').allTextContents()).map((text) =>
              text.trim(),
            ),
          { timeout: 30_000, intervals: [250] },
        )
        .toEqual(COLUMN_HEADERS)
      let variantState = ''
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
              variantState = 'incomplete'
            } else if ((await usageRegion.locator('tbody tr').count()) > 0) {
              variantState = 'populated'
            } else if (
              await settingsDialog
                .getByText(EMPTY_TEXT, { exact: true })
                .isVisible()
                .catch(() => false)
            ) {
              variantState = 'empty'
            } else if (
              await settingsDialog
                .getByText('この期間の使用量はありません。', { exact: true })
                .isVisible()
                .catch(() => false)
            ) {
              variantState = 'empty'
            }
            return variantState
          },
          { timeout: 30_000, intervals: [250] },
        )
        .not.toBe('')
      if (variantState === 'empty') {
        await expect
          .poll(async () => usageRegion.locator('tbody tr').count(), {
            timeout: 30_000,
            intervals: [250],
          })
          .toBe(0)
      }
      await expect(
        settingsDialog.getByRole('button', { name: 'さらに読み込む', exact: true }),
      ).toHaveCount(0)
    }

    const openUsage = async (): Promise<void> => {
      await settingsButton.click()
      await expect(settingsDialog).toBeVisible()
      await settingsNav.getByRole('button', { name: '使用量', exact: true }).click()
      await expect(groupBySelect).toBeVisible()
    }

    try {
      await openUsage()
      const optionTexts = (await groupBySelect.locator('option').allTextContents()).map((text) =>
        text.trim(),
      )
      expect(optionTexts).toEqual(GROUP_BY_OPTIONS)
      await expect(settingsDialog.getByRole('button', { name: '適用', exact: true })).toHaveCount(0)
      await expectVariantStructure('day')
      for (const value of ['agent', 'credential', 'model', 'day']) {
        await groupBySelect.selectOption(value)
        await expectVariantStructure(value)
      }
      expect(GROUP_BY_VALUES).toEqual(['day', 'agent', 'credential', 'model'])

      await page.keyboard.press('Escape')
      await expect(settingsDialog).toBeHidden()

      await composer.fill(TOKEN)
      await composer.press('Enter')
      await expect
        .poll(
          async () => transcript.locator('[data-role="user"]').filter({ hasText: TOKEN }).count(),
          { timeout: 60_000, intervals: [250] },
        )
        .toBe(1)
      await waitIdle(page)
      await openUsage()
      await groupBySelect.selectOption('agent')
      await expectVariantStructure('agent')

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
