/**
 * 記憶 tab empty state and search on an empty set (§7): with a truly empty loaded
 * memory list, searching still shows まだ何も覚えていません (the
 * 表示中の記憶に一致するものがありません text is only for a non-empty set filtering to
 * zero), and the panel stays read-only with no edit/delete controls. Standalone
 * under playwright.config.ts (KODAMA_E2E_SUITE=full) via e2e/boot.ts.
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

  test('記憶 tab empty state and search on empty set', async () => {
    const panel = page.getByRole('complementary', { name: 'エージェントの詳細' })
    const memoryTab = panel.getByRole('tablist', { name: '表示する内容' }).getByRole('tab', {
      name: '記憶',
    })
    const memoryPanel = panel.getByRole('tabpanel', { name: '記憶' })
    const searchBox = memoryPanel.getByRole('searchbox', { name: '記憶を検索' })

    try {
      // 1. Fresh seeded stack. Open 記憶 tab, locate searchbox 記憶を検索, fill zzzprobe.
      await expect(panel).toBeVisible()
      await memoryTab.click()
      await expect(memoryTab).toHaveAttribute('aria-selected', 'true')
      await expect(searchBox).toBeVisible()
      await searchBox.fill('zzzprobe')
      await expect(searchBox).toHaveValue('zzzprobe')
      // Branch on the loaded set (§7): a truly empty set keeps まだ何も覚えていません
      // even with a search term; a non-empty set filtering to zero shows
      // 表示中の記憶に一致するものがありません instead. In full serial runs earlier files
      // (109 seeds lexicographically before 26) may already have materialized records,
      // so emptiness is observed, never assumed.
      const emptyText = memoryPanel.getByText('まだ何も覚えていません')
      const noMatchText = memoryPanel.getByText('表示中の記憶に一致するものがありません')
      let loadedState = ''
      await expect
        .poll(
          async () => {
            if (await emptyText.isVisible().catch(() => false)) loadedState = 'empty'
            else if (await noMatchText.isVisible().catch(() => false)) loadedState = 'nonempty'
            return loadedState
          },
          { timeout: 30_000, intervals: [250] },
        )
        .not.toBe('')
      if (loadedState === 'empty') {
        await expect(noMatchText).toHaveCount(0)
      } else {
        await expect(emptyText).toHaveCount(0)
      }

      // 2. Clear the search.
      await searchBox.fill('')
      await expect(searchBox).toHaveValue('')
      if (loadedState === 'empty') {
        await expect(emptyText).toBeVisible()
      } else {
        await expect(noMatchText).toHaveCount(0)
        await expect(memoryPanel.locator('li').first()).toBeVisible()
      }
      // Read-only panel: no edit/delete controls for memories (§7).
      await expect(memoryPanel.getByRole('button', { name: /編集|削除/ })).toHaveCount(0)

      // 3. Check failure conditions: edit/delete memory controls exist, wrong empty text
      // appears for a truly empty loaded set, or pageerror occurs — covered by the
      // empty-text, wrong-text-absence, no-controls and pageerror assertions above.
      await expect(panel.getByText('表示中の記憶に一致するものがありません')).toHaveCount(0)
      await expect(page.getByText('エージェントに接続できません')).toHaveCount(0)
      expect(pageErrors).toEqual([])
    } finally {
      await fakeControl({ delayMs: 0 }).catch(() => {})
    }
  })
})
