/**
 * Confirmation cancel paths (§8.1/§8/§10.8): the pause alertdialog focuses キャンセル on open,
 * so Enter activates cancel instead of confirming; Escape likewise cancels; and the archive
 * confirm cancels via its キャンセル button. The agent stays 稼働中 with the composer enabled
 * and focus returns to the trigger button — the only agent is never actually paused or
 * archived. Standalone under playwright.config.ts (KODAMA_E2E_SUITE=full) via e2e/boot.ts.
 *
 * @module
 */
import { expect, test, type Page } from '@playwright/test'
import { ensureWorkspace, fakeControl, waitIdle, waitTranscriptLoaded } from '../../boot.ts'

const PAUSE_HEADING = 'Kodama を一時停止しますか？'
const PAUSE_BODY =
  '実行中の処理を止め、待機中の入力を取り下げます。再開しても、取り下げた入力は元に戻りません。'
const ARCHIVE_HEADING = 'Kodama をアーカイブしますか？'
const ARCHIVE_BODY =
  '実行中の処理を止め、待機中の入力を取り下げます。履歴・記憶・設定は残りますが、エージェントを復元しても、取り下げた入力は元に戻りません。'

test.describe.serial('§8 Settings dialog, agents lifecycle and §8.2 credentials', () => {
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

  test('Confirmation cancel paths: pause/archive, Enter never confirms, Esc cancels', async () => {
    const settingsButton = page.getByRole('button', { name: '設定', exact: true })
    const settingsNav = page.getByRole('navigation', { name: '設定の項目' })
    // The settings dialog is identified by the settings nav it contains; other dialogs
    // (hidden alertdialogs) may linger in the DOM, so visibility is asserted, not detachment.
    const settingsDialog = page
      .locator('dialog')
      .filter({ has: page.locator('nav[aria-label="設定の項目"]') })
    const agentsRegion = page.getByRole('region', { name: 'エージェント一覧' })
    const kodamaRow = agentsRegion
      .getByRole('table')
      .getByRole('row')
      .filter({ hasText: 'assistant' })
    const statusCell = kodamaRow.getByRole('cell').nth(1)
    // Hidden pause/archive alertdialogs sit inside the row and reuse the trigger names, so
    // the row actions are the first matches (the triggers precede the dialogs in DOM order).
    const pauseTrigger = kodamaRow.getByRole('button', { name: '一時停止', exact: true }).first()
    const archiveTrigger = kodamaRow
      .getByRole('button', { name: 'アーカイブ', exact: true })
      .first()
    const pauseDialog = page.getByRole('alertdialog').filter({ hasText: PAUSE_HEADING })
    const archiveDialog = page.getByRole('alertdialog').filter({ hasText: ARCHIVE_HEADING })
    const composer = page.getByRole('textbox', { name: 'Kodamaにメッセージ', exact: true })
    const activeElementText = async (): Promise<string> =>
      page.evaluate(() => {
        const el = document.activeElement
        return el instanceof HTMLElement ? (el.textContent ?? '').trim() : ''
      })
    const expectCancelFocused = async (dialog: typeof pauseDialog): Promise<void> => {
      const cancelButton = dialog.getByRole('button', { name: 'キャンセル', exact: true })
      await expect(cancelButton).toBeFocused()
      await expect.poll(activeElementText, { timeout: 30_000, intervals: [250] }).toBe('キャンセル')
    }
    const expectStillRunning = async (): Promise<void> => {
      await expect(statusCell).toHaveText('稼働中')
      await expect(pauseTrigger).toBeVisible()
      await expect(kodamaRow.getByRole('button', { name: '再開', exact: true })).toHaveCount(0)
      await expect(kodamaRow.getByRole('button', { name: '復元', exact: true })).toHaveCount(0)
      await expect(composer).toBeEnabled()
    }

    try {
      // 1. Fresh seeded stack. Open 設定 → agents, click 一時停止 for Kodama.
      await settingsButton.click()
      await expect(settingsDialog).toBeVisible()
      await settingsNav.getByRole('button', { name: 'エージェント', exact: true }).click()
      await expect(agentsRegion).toBeVisible()
      await pauseTrigger.click()
      await expect(pauseDialog).toBeVisible()
      await expect(pauseDialog.getByRole('heading', { name: PAUSE_HEADING })).toBeVisible()
      await expect(pauseDialog).toContainText(PAUSE_BODY)
      await expectCancelFocused(pauseDialog)

      // 2. Press Enter (activates focused キャンセル by design).
      await page.keyboard.press('Enter')
      // Assert not-visible (not detachment): a closed alertdialog element may linger in the DOM.
      await expect(pauseDialog).toBeHidden()
      await expectStillRunning()
      await expect(pauseTrigger).toBeFocused()
      await expect.poll(activeElementText, { timeout: 30_000, intervals: [250] }).toBe('一時停止')

      // 3. Reopen 一時停止 confirm and press Escape; then open アーカイブ confirm and click its キャンセル.
      await pauseTrigger.click()
      await expect(pauseDialog).toBeVisible()
      await expectCancelFocused(pauseDialog)
      await page.keyboard.press('Escape')
      await expect(pauseDialog).toBeHidden()
      // Escape cancels only the alertdialog; the settings dialog itself stays open.
      await expect(settingsDialog).toBeVisible()
      await expectStillRunning()
      await expect(pauseTrigger).toBeFocused()

      await archiveTrigger.click()
      await expect(archiveDialog).toBeVisible()
      await expect(archiveDialog.getByRole('heading', { name: ARCHIVE_HEADING })).toBeVisible()
      await expect(archiveDialog).toContainText(ARCHIVE_BODY)
      await expectCancelFocused(archiveDialog)
      await archiveDialog.getByRole('button', { name: 'キャンセル', exact: true }).click()
      await expect(archiveDialog).toBeHidden()
      await expect(settingsDialog).toBeVisible()
      await expectStillRunning()
      await expect(archiveTrigger).toBeFocused()
      await expect.poll(activeElementText, { timeout: 30_000, intervals: [250] }).toBe('アーカイブ')
      await expect(composer).toBeEnabled()

      // 4. Check failure conditions: Enter confirming pause/archive, initial focus not on
      // キャンセル, Escape not cancelling, or focus not restored to the trigger — covered by
      // the assertions above. The only agent is never actually paused or archived here.
    } finally {
      // Close any open confirm, then the settings dialog (Escape), so later serial tests
      // start clean. Cancel paths only: never confirm a pause/archive here.
      if (await pauseDialog.isVisible().catch(() => false)) {
        await page.keyboard.press('Escape').catch(() => {})
      }
      if (await archiveDialog.isVisible().catch(() => false)) {
        await page.keyboard.press('Escape').catch(() => {})
      }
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
