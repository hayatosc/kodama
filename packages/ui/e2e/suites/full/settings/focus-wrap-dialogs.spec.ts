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
const BACKGROUND_LABELS = ['設定', 'Kodamaにメッセージ']
const BACKGROUND_PREFIXES = ['メイン Kodama', 'Memory agent', 'Kodama 稼働中']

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

  test('Focus wrap: settings dialog + pause alertdialog', async () => {
    const settingsButton = page.getByRole('button', { name: '設定', exact: true })
    const settingsNav = page.getByRole('navigation', { name: '設定の項目' })
    const settingsDialog = page
      .locator('dialog')
      .filter({ has: page.locator('nav[aria-label="設定の項目"]') })
    const closeButton = settingsDialog.getByRole('button', { name: '設定を閉じる' })
    const agentsRegion = page.getByRole('region', { name: 'エージェント一覧' })
    const kodamaRow = agentsRegion
      .getByRole('table')
      .getByRole('row')
      .filter({ hasText: 'assistant' })
    const statusCell = kodamaRow.getByRole('cell').nth(1)
    const pauseTrigger = kodamaRow.getByRole('button', { name: '一時停止', exact: true }).first()
    const pauseDialog = page.getByRole('alertdialog').filter({ hasText: PAUSE_HEADING })
    const pauseCancel = pauseDialog.getByRole('button', { name: 'キャンセル', exact: true })
    const composer = page.getByRole('textbox', { name: 'Kodamaにメッセージ', exact: true })

    interface ActiveInfo {
      tag: string
      label: string
      isBody: boolean
      inSettings: boolean
      inAlert: boolean
    }
    const activeInfo = async (): Promise<ActiveInfo> =>
      page.evaluate(() => {
        const el = document.activeElement
        if (!(el instanceof HTMLElement)) {
          return { tag: '', label: '', isBody: false, inSettings: false, inAlert: false }
        }
        const settings =
          [...document.querySelectorAll('dialog')].find((d) =>
            d.querySelector('nav[aria-label="設定の項目"]'),
          ) ?? null
        const alertdialog =
          [...document.querySelectorAll('[role="alertdialog"]')].find((d) =>
            (d.textContent ?? '').includes('Kodama を一時停止しますか？'),
          ) ?? null
        const isBody = el === document.body
        const label = isBody
          ? 'BODY'
          : (el.getAttribute('aria-label') ?? (el.textContent ?? '').trim())
        return {
          tag: el.tagName,
          label,
          isBody,
          inSettings: settings?.contains(el) ?? false,
          inAlert: alertdialog?.contains(el) ?? false,
        }
      })
    const expectNeverBackground = (info: ActiveInfo, surface: 'inSettings' | 'inAlert'): void => {
      expect(info[surface], 'focus escaped to <' + info.tag + '> ' + info.label).toBe(true)
      expect(BACKGROUND_LABELS).not.toContain(info.label)
      for (const prefix of BACKGROUND_PREFIXES) {
        expect(info.label.startsWith(prefix)).toBe(false)
      }
    }
    const tabAndRecord = async (
      records: ActiveInfo[],
      surface: 'inSettings' | 'inAlert',
    ): Promise<ActiveInfo> => {
      await page.keyboard.press('Tab')
      const info = await activeInfo()
      records.push(info)
      expectNeverBackground(info, surface)
      return info
    }

    try {
      await settingsButton.click()
      await expect(settingsDialog).toBeVisible()
      await settingsNav.getByRole('button', { name: 'エージェント', exact: true }).click()
      await expect(agentsRegion).toBeVisible()
      await closeButton.focus()
      await expect(closeButton).toBeFocused()
      const settingsRecords: ActiveInfo[] = []
      for (let tabIndex = 0; tabIndex < 8; tabIndex += 1) {
        await tabAndRecord(settingsRecords, 'inSettings')
      }
      expect(settingsRecords.some((info) => info.inSettings && info.label === 'エージェント')).toBe(
        true,
      )
      await expect(settingsDialog).toBeVisible()

      await pauseTrigger.click()
      await expect(pauseDialog).toBeVisible()
      await expect(pauseDialog.getByRole('heading', { name: PAUSE_HEADING })).toBeVisible()
      await expect(pauseDialog).toContainText(PAUSE_BODY)
      await expect(pauseCancel).toBeFocused()
      const initialInfo = await activeInfo()
      expect(initialInfo.inAlert).toBe(true)
      expect(initialInfo.label).toBe('キャンセル')
      const alertRecords: ActiveInfo[] = []
      for (let tabIndex = 0; tabIndex < 3; tabIndex += 1) {
        await tabAndRecord(alertRecords, 'inAlert')
      }
      expect(alertRecords.some((info) => info.inAlert && info.label === 'キャンセル')).toBe(true)
      await expect(pauseDialog).toBeVisible()
      await page.keyboard.press('Escape')
      await expect(pauseDialog).toBeHidden()
      await expect(settingsDialog).toBeVisible()
      await expect(pauseTrigger).toBeFocused()
      const afterEsc = await activeInfo()
      expect(afterEsc.label).toBe('一時停止')
      await expect(statusCell).toHaveText('稼働中')
      await expect(kodamaRow.getByRole('button', { name: '再開', exact: true })).toHaveCount(0)
      await expect(composer).toBeEnabled()
      await page.keyboard.press('Escape')
      await expect(settingsDialog).toBeHidden()
    } finally {
      if (await pauseDialog.isVisible().catch(() => false)) {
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
