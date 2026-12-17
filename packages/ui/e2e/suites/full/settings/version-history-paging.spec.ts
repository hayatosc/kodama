import { expect, test, type Page } from '@playwright/test'
import {
  ensureWorkspace,
  fakeControl,
  userPillCount,
  waitIdle,
  waitTranscriptLoaded,
} from '../../../support/boot.ts'

const SEEDED_KEY = 'sk-fake-e2e-key-0123456789'
const HISTORY_PAGE_SIZE = 50
const TARGET_VERSION = 51
const SEEDED_MODEL = 'GPT-6 Luna'
const ALT_MODEL = 'GPT-5.1'
const TOKEN = 'VERS76TOKEN'

test.describe.serial('§8 Settings dialog, agents lifecycle and §8.2 credentials', () => {
  let page: Page

  test.beforeAll(async ({ browser }) => {
    test.setTimeout(600_000)
    page = await browser.newPage()
    await page.setViewportSize({ width: 1280, height: 800 })
    await ensureWorkspace(page, SEEDED_KEY)
    await waitTranscriptLoaded(page)
    await waitIdle(page)
    await fakeControl({ delayMs: 0 })
  })

  test.afterAll(async () => {
    await page.close()
  })

  test('Version-history paging with >50 versions', async () => {
    test.setTimeout(600_000)
    const panel = page.getByRole('complementary', { name: 'エージェントの詳細' })
    const detailsTab = panel.getByRole('tablist', { name: '表示する内容' }).getByRole('tab', {
      name: '詳細',
    })
    const modelButton = panel.getByRole('button', { name: /^モデル / })
    const composer = page.getByRole('textbox', { name: 'Kodamaにメッセージ', exact: true })
    const transcript = page.locator('[data-slot="transcript"]')
    const settingsButton = page.getByRole('button', { name: '設定' }).first()
    const settingsNav = page.getByRole('navigation', { name: '設定の項目' })
    const settingsDialog = page
      .locator('dialog')
      .filter({ has: page.locator('nav[aria-label="設定の項目"]') })
    const agentsRegion = page.getByRole('region', { name: 'エージェント一覧' })
    const versionHeading = settingsDialog.getByRole('heading', {
      name: /設定（バージョン \d+）/,
    })
    const appliedParagraph = settingsDialog
      .locator('p')
      .filter({ hasText: /適用済み \d+ \/ 最新 \d+/ })
    const historyRegion = settingsDialog.getByRole('region', { name: 'バージョン履歴' })
    const historyRows = historyRegion.locator('tbody tr')
    const loadMoreButton = settingsDialog.getByRole('button', {
      name: 'さらに読み込む',
      exact: true,
    })

    const closeToasts = async (): Promise<void> => {
      const closers = page.getByRole('button', { name: '通知を閉じる' })
      for (let index = 0; index < 10; index += 1) {
        if ((await closers.count().catch(() => 0)) === 0) break
        await closers
          .first()
          .click()
          .catch(() => {})
      }
    }
    const currentModelText = async (): Promise<string> =>
      (await modelButton.textContent().catch(() => '')) ?? ''
    const headingVersion = async (): Promise<number> => {
      const text = (await versionHeading.textContent().catch(() => '')) ?? ''
      const match = /バージョン (\d+)/.exec(text)
      return match?.[1] === undefined ? 0 : Number(match[1])
    }
    const selectModel = async (model: string): Promise<void> => {
      await closeToasts()
      await expect(panel).toBeVisible()
      await detailsTab.click()
      await expect(detailsTab).toHaveAttribute('aria-selected', 'true')
      await expect(modelButton).toBeEnabled({ timeout: 30_000 })
      await modelButton.click()
      await page.getByRole('combobox', { name: 'モデルを検索' }).fill(model)
      const exactOption = new RegExp('^' + model.split('.').join('\\.') + '(（選択中）)?$')
      await page.getByRole('option', { name: exactOption }).click()
      await expect
        .poll(async () => currentModelText(), { timeout: 30_000, intervals: [250] })
        .toContain(model)
    }
    const openSettingsAgentDetail = async (): Promise<void> => {
      await closeToasts()
      if (!(await settingsDialog.isVisible().catch(() => false))) {
        await settingsButton.click()
        await expect(settingsDialog).toBeVisible({ timeout: 30_000 })
      }
      await settingsNav.getByRole('button', { name: 'エージェント', exact: true }).click()
      if (await agentsRegion.isVisible().catch(() => false)) {
        await agentsRegion.getByRole('link', { name: 'Kodama', exact: true }).click()
      }
      await expect(versionHeading).toBeVisible({ timeout: 30_000 })
    }
    const closeSettings = async (): Promise<void> => {
      if (await settingsDialog.isVisible().catch(() => false)) {
        await page.keyboard.press('Escape')
        await expect(settingsDialog).toBeHidden({ timeout: 30_000 })
      }
    }
    const expectSettingsParityAtVersion = async (expectedVersion: number): Promise<void> => {
      await openSettingsAgentDetail()
      await expect
        .poll(
          async () => {
            const headingText = ((await versionHeading.textContent().catch(() => '')) ?? '').trim()
            const appliedText = (
              (await appliedParagraph.textContent().catch(() => '')) ?? ''
            ).trim()
            return (
              headingText === '設定（バージョン ' + String(expectedVersion) + '）' &&
              appliedText ===
                '適用済み ' + String(expectedVersion) + ' / 最新 ' + String(expectedVersion)
            )
          },
          { timeout: 30_000, intervals: [250] },
        )
        .toBe(true)
      await closeSettings()
    }
    const sendChatToken = async (): Promise<void> => {
      await expect(composer).toBeVisible()
      await composer.fill(TOKEN)
      await composer.press('Enter')
      await expect
        .poll(async () => userPillCount(page, TOKEN), { timeout: 30_000, intervals: [250] })
        .toBe(1)
      await waitIdle(page)
      expect(await userPillCount(page, TOKEN)).toBe(1)
      await expect
        .poll(async () => transcript.getByText('fake-answer[' + TOKEN + ']').count(), {
          timeout: 60_000,
          intervals: [250],
        })
        .toBe(1)
    }
    const readHistoryRows = async (): Promise<string[][]> => {
      const count = await historyRows.count()
      const rows: string[][] = []
      for (let index = 0; index < count; index += 1) {
        rows.push(
          (await historyRows.nth(index).locator('td').allTextContents()).map((text) => text.trim()),
        )
      }
      return rows
    }

    let latestVersion = 0
    let currentModel = SEEDED_MODEL

    try {
      await expect(panel).toBeVisible()
      await detailsTab.click()
      await expect(detailsTab).toHaveAttribute('aria-selected', 'true')
      await openSettingsAgentDetail()
      await expect
        .poll(async () => headingVersion(), { timeout: 30_000, intervals: [250] })
        .toBeGreaterThan(0)
      const startVersion = await headingVersion()
      latestVersion = startVersion
      await closeSettings()
      const initialModelText = await currentModelText()
      currentModel = initialModelText.includes(SEEDED_MODEL) ? SEEDED_MODEL : ALT_MODEL
      expect(initialModelText).toContain(currentModel)

      let togglesRun = 0
      let spotChecked = false
      while (latestVersion < TARGET_VERSION) {
        const target = currentModel === SEEDED_MODEL ? ALT_MODEL : SEEDED_MODEL
        await selectModel(target)
        currentModel = target
        latestVersion += 1
        togglesRun += 1
        await expectSettingsParityAtVersion(latestVersion)
        if (!spotChecked && togglesRun === 1) {
          await sendChatToken()
          spotChecked = true
        }
      }
      if (!spotChecked) {
        await sendChatToken()
        spotChecked = true
      }
      await openSettingsAgentDetail()
      await expect
        .poll(
          async () =>
            (await headingVersion()) === latestVersion &&
            ((await appliedParagraph.textContent().catch(() => '')) ?? '').trim() ===
              '適用済み ' + String(latestVersion) + ' / 最新 ' + String(latestVersion),
          { timeout: 30_000, intervals: [250] },
        )
        .toBe(true)
      const historyTable = historyRegion.getByRole('table')
      await expect(historyTable).toBeVisible()
      const headerTexts = (await historyTable.getByRole('columnheader').allTextContents()).map(
        (text) => text.trim(),
      )
      expect(headerTexts).toEqual(['バージョン', '日時', '変更元', 'メモ', '戻す'])
      await expect
        .poll(async () => historyRows.count(), { timeout: 30_000, intervals: [250] })
        .toBe(HISTORY_PAGE_SIZE)
      await expect(loadMoreButton).toBeVisible({ timeout: 30_000 })
      const firstPageRows = await readHistoryRows()
      const firstPageVersions = firstPageRows.map((row) => Number(row[0]))
      const expectedFirstPage: number[] = []
      for (let version = latestVersion; version > latestVersion - HISTORY_PAGE_SIZE; version -= 1) {
        expectedFirstPage.push(version)
      }
      expect(firstPageVersions).toEqual(expectedFirstPage)

      let pageTurns = 0
      while (pageTurns < 10 && (await loadMoreButton.isVisible().catch(() => false))) {
        const beforeCount = await historyRows.count()
        await loadMoreButton.click()
        await expect
          .poll(async () => historyRows.count(), { timeout: 30_000, intervals: [250] })
          .toBeGreaterThan(beforeCount)
        pageTurns += 1
      }
      await expect(loadMoreButton).toBeHidden({ timeout: 30_000 })
      const allRows = await readHistoryRows()
      const versions = allRows.map((row) => Number(row[0]))
      const expectedVersions: number[] = []
      for (let version = latestVersion; version >= 1; version -= 1) {
        expectedVersions.push(version)
      }
      expect(versions).toEqual(expectedVersions)
      expect(new Set(versions).size).toBe(versions.length)
      expect(versions.slice(0, HISTORY_PAGE_SIZE)).toEqual(firstPageVersions)
      const version1Row = allRows.find((row) => row[0] === '1')
      expect(version1Row).toBeDefined()
      expect(version1Row?.[2]).toBe('手動')
      expect(version1Row?.[3]).toBe('create')

      await closeSettings()
    } finally {
      try {
        await closeSettings()
        const modelText = await currentModelText()
        if (!modelText.includes(SEEDED_MODEL)) {
          await selectModel(SEEDED_MODEL)
          currentModel = SEEDED_MODEL
          latestVersion += 1
          await expectSettingsParityAtVersion(latestVersion)
        } else {
          await expectSettingsParityAtVersion(latestVersion)
        }
        await expect
          .poll(async () => currentModelText(), { timeout: 30_000, intervals: [250] })
          .toContain(SEEDED_MODEL)
      } catch {}
      await closeSettings().catch(() => {})
      await fakeControl({ delayMs: 0 }).catch(() => {})
    }
  })
})
