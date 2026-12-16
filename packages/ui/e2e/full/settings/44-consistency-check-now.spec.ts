/**
 * Consistency check (§8.5): the 整合性 section starts from whatever stored state the stack
 * carries — a fresh stack is unchecked (まだチェックしていません), but in a shared serial run
 * an earlier file may already have clicked 今すぐチェック, so the initial state is recorded,
 * never hard-asserted as unchecked. Clicking 今すぐチェック (polled enabled) runs the check:
 * the settings-scope 通知 region shows the toast チェックしました (and exactly one toaster
 * holds it — never the page toaster, §8 two toasters), 最終チェック： appears, and the five
 * badges render in fixed order each with an integer count or 不明. When every count is 0 the
 * clean text 不整合は見つかりませんでした。 shows and no 検出された不整合 findings table
 * (located by role+name) exists. Standalone under playwright.config.ts (KODAMA_E2E_SUITE=full) via e2e/boot.ts.
 *
 * @module
 */
import { expect, test, type Page } from '@playwright/test'
import { ensureWorkspace, fakeControl, waitIdle, waitTranscriptLoaded } from '../../boot.ts'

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
    // The settings dialog is identified by the settings nav it contains.
    const settingsDialog = page
      .locator('dialog')
      .filter({ has: page.locator('nav[aria-label="設定の項目"]') })
    const checkButton = settingsDialog.getByRole('button', { name: '今すぐチェック', exact: true })
    const badges = settingsDialog.locator('[data-slot="badge"]')
    // Toasts inside settings are scoped to the dialog 通知 region (there is also a page region).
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
      // 1. Fresh seeded stack. Open 設定 → 整合性 before any check this run (fresh stack guarantees unchecked).
      await settingsButton.click()
      await expect(settingsDialog).toBeVisible()
      await settingsNav.getByRole('button', { name: '整合性', exact: true }).click()
      await expect(checkButton).toBeVisible()
      // Record the initial state instead of hard-asserting unchecked: on a shared serial stack
      // a previous file may already have run a check, and the stored result is reread (§8.5).
      await expect.poll(panelState, { timeout: 30_000, intervals: [250] }).not.toBe('loading')
      const initiallyUnchecked = (await panelState()) === 'unchecked'
      if (initiallyUnchecked) {
        await expect(settingsDialog.getByText(UNCHECKED_TEXT, { exact: true })).toBeVisible()
      }
      await expect(checkButton).toBeEnabled()

      // 2. Click 今すぐチェック; poll until 最終チェック：{日時} appears (button disabled while running, §8.5). Read toast inside the settings toaster.
      await expect(checkButton).toBeEnabled({ timeout: 30_000 })
      await checkButton.click()
      await expect
        .poll(
          async () => ((await settingsDialog.textContent()) ?? '').includes(FINAL_CHECK_PREFIX),
          { timeout: 60_000, intervals: [250] },
        )
        .toBe(true)
      await expect(checkButton).toBeEnabled({ timeout: 30_000 })
      // The success toast lands in the settings-scope 通知 region, and exactly one toaster
      // holds it — the page toaster must stay empty (§8 two toasters).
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
      // Five badges in fixed order, each with an integer count or 不明 (failed check).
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
        // Order is asserted by DOM order of the badge elements in the panel.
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

      // Close settings with Escape at the end.
      await page.keyboard.press('Escape')
      await expect(settingsDialog).toBeHidden()

      // 3. Check failure conditions: the check not running from the button, badges reordering,
      // clean state fabricating findings, or the toast appearing in the page toaster instead of
      // settings — covered by the assertions above.
    } finally {
      // Close the settings dialog (Escape) if it is still open so later serial tests start clean.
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
