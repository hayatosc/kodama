/**
 * 詳細 tab empty reservations and provider/model pickers (§7): the 予約 section shows
 * 予約はありません with no creation control (reservations are tool-created only), and the
 * 設定 pickers are buttons named プロバイダー openai / モデル GPT-6 Luna, not comboboxes.
 * The アクティビティ heading is asserted with invariants only (SPEC §12 S9 suspect: the
 * empty activity list may be silent). Standalone under playwright.config.ts (KODAMA_E2E_SUITE=full) via
 * e2e/boot.ts.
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

  test('詳細 tab: empty reservations shape and provider/model pickers', async () => {
    const panel = page.getByRole('complementary', { name: 'エージェントの詳細' })
    const tabs = panel.getByRole('tablist', { name: '表示する内容' })
    const detailsTab = tabs.getByRole('tab', { name: '詳細' })
    const providerPicker = panel.getByRole('button', { name: 'プロバイダー openai' })
    // Model value is captured dynamically: earlier serial files may legitimately have
    // switched models (25/29/30), so never hardcode the seeded GPT-6 Luna here.
    const modelPicker = panel.getByRole('button', { name: /^モデル / })

    try {
      // 1. Fresh seeded stack, desktop. Open complementary エージェントの詳細, tablist 表示する内容, select 詳細 tab.
      await expect(panel).toBeVisible()
      await expect(tabs).toBeVisible()
      await detailsTab.click()
      await expect(detailsTab).toHaveAttribute('aria-selected', 'true')
      await expect(panel.getByRole('heading', { name: '予約' })).toBeVisible()
      await expect(panel.getByText('予約はありません')).toBeVisible()
      // Picker buttons are transiently disabled right after load (plan divergence D10);
      // poll the enabled state instead of sleeping.
      await expect(providerPicker).toBeEnabled({ timeout: 30_000 })
      await expect(modelPicker).toBeEnabled({ timeout: 30_000 })
      await expect(providerPicker).toBeVisible()
      await expect(modelPicker).toBeVisible()
      // Pickers are buttons, not comboboxes (§7).
      await expect(panel.getByRole('combobox', { name: 'プロバイダー openai' })).toHaveCount(0)
      await expect(panel.getByRole('combobox', { name: /^モデル / })).toHaveCount(0)

      // 2. Check アクティビティ section presence.
      // SPEC §12 S9 suspect: assert only that the heading renders and no pageerror occurs;
      // the silent empty list shape is never asserted as expected behavior.
      await expect(panel.getByRole('heading', { name: 'アクティビティ' })).toBeVisible()
      expect(pageErrors).toEqual([])

      // 3. Check failure conditions: a create-reservation control exists, picker accessible
      // names use combobox role, or §10 invariants break — covered by the no-create-control,
      // button-not-combobox and pageerror assertions above and below.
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
