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

  test('Model combobox: open, search filter, no-match text, Esc focus return', async () => {
    const panel = page.getByRole('complementary', { name: 'エージェントの詳細' })
    const detailsTab = panel.getByRole('tablist', { name: '表示する内容' }).getByRole('tab', {
      name: '詳細',
    })
    const modelButton = panel.getByRole('button', { name: /^モデル / })
    const searchBox = page.getByRole('combobox', { name: 'モデルを検索' })
    const listbox = page.getByRole('listbox').first()

    try {
      await expect(panel).toBeVisible()
      await detailsTab.click()
      await expect(detailsTab).toHaveAttribute('aria-selected', 'true')
      await expect(modelButton).toBeEnabled({ timeout: 30_000 })
      const currentModel = ((await modelButton.textContent()) ?? '').trim()
      expect(currentModel).not.toBe('')
      await modelButton.click()
      await expect(searchBox).toBeVisible()
      await expect(searchBox).toHaveAttribute('aria-expanded', 'true')
      await expect(searchBox).toBeFocused()
      await expect(listbox).toBeVisible()
      await expect(
        page.getByRole('option', {
          name: new RegExp(currentModel.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '.*選択中'),
        }),
      ).toBeVisible()

      await searchBox.fill('zzz-no-match-xyz')
      await expect(page.getByText('一致するものがありません')).toBeVisible()

      await page.keyboard.press('Escape')
      await expect(searchBox).toBeHidden()
      await expect(modelButton).toBeFocused()
      await expect(modelButton).toBeVisible()
      await expect(modelButton).toBeEnabled()

      await expect(modelButton).toBeVisible()
      await expect(modelButton).toHaveText(currentModel)
      await expect(page.getByText('エージェントに接続できません')).toHaveCount(0)
      expect(pageErrors).toEqual([])
    } finally {
      await page.keyboard.press('Escape').catch(() => {})
      await fakeControl({ delayMs: 0 }).catch(() => {})
    }
  })
})
