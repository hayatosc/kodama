import { expect, test, type Page } from '@playwright/test'
import {
  ensureWorkspace,
  fakeControl,
  waitIdle,
  waitTranscriptLoaded,
} from '../../../support/boot.ts'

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
    const settingsDialog = page
      .locator('dialog')
      .filter({ has: page.locator('nav[aria-label="設定の項目"]') })
    const agentsRegion = page.getByRole('region', { name: 'エージェント一覧' })
    const kodamaRow = agentsRegion
      .getByRole('table')
      .getByRole('row')
      .filter({ hasText: 'assistant' })
    const statusCell = kodamaRow.getByRole('cell').nth(1)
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
      await settingsButton.click()
      await expect(settingsDialog).toBeVisible()
      await settingsNav.getByRole('button', { name: 'エージェント', exact: true }).click()
      await expect(agentsRegion).toBeVisible()
      await pauseTrigger.click()
      await expect(pauseDialog).toBeVisible()
      await expect(pauseDialog.getByRole('heading', { name: PAUSE_HEADING })).toBeVisible()
      await expect(pauseDialog).toContainText(PAUSE_BODY)
      await expectCancelFocused(pauseDialog)

      await page.keyboard.press('Enter')
      await expect(pauseDialog).toBeHidden()
      await expectStillRunning()
      await expect(pauseTrigger).toBeFocused()
      await expect.poll(activeElementText, { timeout: 30_000, intervals: [250] }).toBe('一時停止')

      await pauseTrigger.click()
      await expect(pauseDialog).toBeVisible()
      await expectCancelFocused(pauseDialog)
      await page.keyboard.press('Escape')
      await expect(pauseDialog).toBeHidden()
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
    } finally {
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
