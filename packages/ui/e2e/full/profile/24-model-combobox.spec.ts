/**
 * Model combobox open/search/Esc (§7): opening the モデル picker exposes the
 * モデルを検索 combobox focused with its listbox and the （選択中） current option; a
 * no-match search shows 一致するものがありません; Escape closes without changing the
 * model and returns focus to the trigger (§10.8). The listbox is located loosely by
 * role only (its accessible name is the English "Suggestions..."); the combobox and
 * the no-match text are the contract. Standalone under
 * playwright.config.ts (KODAMA_E2E_SUITE=full) via e2e/boot.ts.
 *
 * @module
 */
import { expect, test, type Page } from '@playwright/test'
import { ensureWorkspace, fakeControl, waitIdle, waitTranscriptLoaded } from '../../boot.ts'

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
    // Capture the current model dynamically: earlier serial files may have switched it.
    const modelButton = panel.getByRole('button', { name: /^モデル / })
    const searchBox = page.getByRole('combobox', { name: 'モデルを検索' })
    const listbox = page.getByRole('listbox').first()

    try {
      // 1. Fresh seeded stack. In 詳細 tab click button モデル GPT-6 Luna (poll until enabled first — buttons are transiently disabled right after load, see generator notes).
      await expect(panel).toBeVisible()
      await detailsTab.click()
      await expect(detailsTab).toHaveAttribute('aria-selected', 'true')
      // Transiently disabled right after load (plan divergence D10); poll enabled state.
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

      // 2. Fill the search with zzz-no-match-xyz.
      await searchBox.fill('zzz-no-match-xyz')
      await expect(page.getByText('一致するものがありません')).toBeVisible()

      // 3. Press Escape.
      await page.keyboard.press('Escape')
      await expect(searchBox).toBeHidden()
      await expect(modelButton).toBeFocused()
      await expect(modelButton).toBeVisible()
      await expect(modelButton).toBeEnabled()

      // 4. Check failure conditions: search box name differs, no-match text absent, Esc
      // changes the saved model, or focus is lost to body — covered by the search-box,
      // no-match, unchanged-name and focus assertions above.
      await expect(modelButton).toBeVisible()
      await expect(modelButton).toHaveText(currentModel)
      await expect(page.getByText('エージェントに接続できません')).toHaveCount(0)
      expect(pageErrors).toEqual([])
    } finally {
      // The model is never changed in this scenario; close the popup if it is still open
      // so a failure cannot leak an open picker into the next serial test.
      await page.keyboard.press('Escape').catch(() => {})
      await fakeControl({ delayMs: 0 }).catch(() => {})
    }
  })
})
