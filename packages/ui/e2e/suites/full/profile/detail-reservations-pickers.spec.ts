import { expect, test, type Page } from '@playwright/test'
import {
  ensureWorkspace,
  fakeControl,
  waitIdle,
  waitTranscriptLoaded,
} from '../../../support/boot.ts'

test.describe.serial('§7 Profile panel (detail/memory/tools)', () => {
  let page: Page
  const pageErrors: string[] = []

  test.beforeAll(async ({ browser }) => {
    test.setTimeout(600_000)
    page = await browser.newPage()
    page.on('pageerror', (error) => {
      pageErrors.push(String(error))
    })
    await page.setViewportSize({ width: 1280, height: 800 })
    await ensureWorkspace(page, 'sk-fake-e2e-key-0123456789')
    await waitTranscriptLoaded(page)
    await waitIdle(page)
    await fakeControl({ delayMs: 0 })
  })

  test.afterAll(async () => {
    await page.close()
  })

  test('詳細 tab: empty reservations shape and provider/model pickers', async () => {
    const panel = page.getByRole('complementary', { name: 'エージェントの詳細' })
    const tabs = panel.getByRole('tablist', { name: '表示する内容' })
    const detailsTab = tabs.getByRole('tab', { name: '詳細' })
    const providerPicker = panel.getByRole('button', { name: 'プロバイダー openai' })
    const modelPicker = panel.getByRole('button', { name: /^モデル / })

    try {
      await expect(panel).toBeVisible()
      await expect(tabs).toBeVisible()
      await detailsTab.click()
      await expect(detailsTab).toHaveAttribute('aria-selected', 'true')
      await expect(panel.getByRole('heading', { name: '予約' })).toBeVisible()
      await expect(panel.getByText('予約はありません')).toBeVisible()
      await expect(providerPicker).toBeEnabled({ timeout: 30_000 })
      await expect(modelPicker).toBeEnabled({ timeout: 30_000 })
      await expect(providerPicker).toBeVisible()
      await expect(modelPicker).toBeVisible()
      await expect(panel.getByRole('combobox', { name: 'プロバイダー openai' })).toHaveCount(0)
      await expect(panel.getByRole('combobox', { name: /^モデル / })).toHaveCount(0)

      await expect(panel.getByRole('heading', { name: 'アクティビティ' })).toBeVisible()
      expect(pageErrors).toEqual([])

      await expect(
        panel.getByRole('button', { name: /予約を作成|予約を追加|新規の予約/ }),
      ).toHaveCount(0)
      await expect(page.getByText('エージェントに接続できません')).toHaveCount(0)
      expect(pageErrors).toEqual([])
    } finally {
      await fakeControl({ delayMs: 0 }).catch(() => {})
    }
  })
})
