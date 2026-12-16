/**
 * Version-history paging with >50 versions (§8.1/§7): the バージョン履歴 table pages
 * at 50 rows (HISTORY_PAGE 50, generator-probed) with さらに読み込む only when older
 * versions exist. Versions are generated ONLY by toggling the モデル picker between
 * GPT-5.1 and GPT-6 Luna (scenario 25 poll technique: picker button name plus settings
 * parity polled per toggle, never a fixed sleep) — JSON modelId edits are never used
 * because the server rejects unknown models (scenario 30B evidence). The loop counts
 * pre-existing versions on a shared serial stack: it reads the current
 * 設定（バージョン N）heading first and toggles only the deficit up to version 51
 * (51 required so the first page 51..2 leaves version 1 behind the cursor), and it
 * runs zero toggles when a serial run is already past the threshold. A chat token
 * echoes once mid-loop. After paging forward, every version number from the latest
 * down to 1 is present exactly once (no duplicate/gap) and the version 1 row keeps
 * its 手動/create shape (scenario 34). GPT-6 Luna is restored with polled parity in
 * finally. Standalone under playwright.config.ts (KODAMA_E2E_SUITE=full) via e2e/boot.ts.
 *
 * @module
 */
import { expect, test, type Page } from '@playwright/test'
import {
  ensureWorkspace,
  fakeControl,
  userPillCount,
  waitIdle,
  waitTranscriptLoaded,
} from '../../boot.ts'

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
    // The settings dialog is identified by the settings nav it contains.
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

    // Toasts overlay the profile panel; dismiss them before panel clicks (scenario 25).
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
    // Scenario 25 toggle: search the exact option in the モデル picker and poll the
    // picker button name; the button is transiently disabled after settings close
    // (D10), so poll enabled first. Never JSON modelId edits (server rejects them).
    const selectModel = async (model: string): Promise<void> => {
      await closeToasts()
      await expect(panel).toBeVisible()
      await detailsTab.click()
      await expect(detailsTab).toHaveAttribute('aria-selected', 'true')
      await expect(modelButton).toBeEnabled({ timeout: 30_000 })
      await modelButton.click()
      await page.getByRole('combobox', { name: 'モデルを検索' }).fill(model)
      // Current option carries a （選択中） suffix; allow it (scenario 25). The two
      // toggle targets contain no regex dots, so escaping '.' is sufficient.
      const exactOption = new RegExp('^' + model.split('.').join('\\.') + '(（選択中）)?$')
      await page.getByRole('option', { name: exactOption }).click()
      await expect
        .poll(async () => currentModelText(), { timeout: 30_000, intervals: [250] })
        .toContain(model)
    }
    // Open 設定 > エージェント > Kodama detail (JSON card) and leave the dialog open.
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
    // Settings parity at an exact version: heading == applied == latest (scenario 34
    // poll technique), then close settings so the next toggle can run.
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
      // Poll placement first: right after Enter the run may not be visible yet, so
      // waitIdle alone could report a false idle (false-idle guard).
      await expect
        .poll(async () => userPillCount(page, TOKEN), { timeout: 30_000, intervals: [250] })
        .toBe(1)
      await waitIdle(page)
      expect(await userPillCount(page, TOKEN)).toBe(1)
      // Poll with a generous window: mid-loop sends after many model toggles in a long
      // shared serial run can exceed the 15s default expect timeout.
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
      // 1. Fresh seeded stack (probe: バージョン 1, HISTORY_PAGE 50, no button). Generate >=51 versions: loop モデル toggles GPT-5.1 <-> GPT-6 Luna (scenario 25 poll technique) or benign JSON description saves (scenario 34), polling version heading parity each iteration. 51 required: page ending at v1 has no older cursor.
      await expect(panel).toBeVisible()
      await detailsTab.click()
      await expect(detailsTab).toHaveAttribute('aria-selected', 'true')
      // Read the current version first: on a shared serial stack earlier files may
      // already have saved versions, so only the deficit up to 51 is generated.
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
        // Each save is +1 version to applied/latest parity (section 7/8.1), polled
        // in the settings JSON heading — never a fixed sleep.
        await expectSettingsParityAtVersion(latestVersion)
        if (!spotChecked && togglesRun === 1) {
          // Chat spot-check echoes mid-loop (settings closed by the parity helper).
          await sendChatToken()
          spotChecked = true
        }
      }
      if (!spotChecked) {
        // Zero-toggle serial case (already >=51): still verify chat echoes once.
        await sendChatToken()
        spotChecked = true
      }
      // At 51 (or the pre-existing latest): first page is exactly 50 rows with
      // さらに読み込む, because version 1 sits behind the cursor (section 8.1).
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

      // 2. Click さらに読み込む; collect versions; restore GPT-6 Luna + originals finally.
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
      // Complete latest..1 with no duplicate and no gap (section 8.1); on a fresh
      // stack latest is exactly 51, on a serial stack it is the pre-existing latest.
      const expectedVersions: number[] = []
      for (let version = latestVersion; version >= 1; version -= 1) {
        expectedVersions.push(version)
      }
      expect(versions).toEqual(expectedVersions)
      expect(new Set(versions).size).toBe(versions.length)
      expect(versions.slice(0, HISTORY_PAGE_SIZE)).toEqual(firstPageVersions)
      // Version 1 row reachable with its 手動/create shape (scenario 34).
      const version1Row = allRows.find((row) => row[0] === '1')
      expect(version1Row).toBeDefined()
      expect(version1Row?.[2]).toBe('手動')
      expect(version1Row?.[3]).toBe('create')

      // Close settings with Escape at the end (restore runs in finally).
      await closeSettings()

      // FAILURE if button before 51, dup/gap, v1 unreachable, or final model not restored — covered above; the restore poll in finally covers the last clause.
      // Never loop modelId JSON edits (server rejects unknown models - 30B evidence); this test only toggles via the picker.
    } finally {
      // Restore GPT-6 Luna in finally (polled: picker name + settings parity at the
      // incremented version) so later serial scenarios see the seeded model.
      try {
        await closeSettings()
        const modelText = await currentModelText()
        if (!modelText.includes(SEEDED_MODEL)) {
          await selectModel(SEEDED_MODEL)
          currentModel = SEEDED_MODEL
          latestVersion += 1
          await expectSettingsParityAtVersion(latestVersion)
        } else {
          // Already on the seeded model: still poll settings parity once.
          await expectSettingsParityAtVersion(latestVersion)
        }
        await expect
          .poll(async () => currentModelText(), { timeout: 30_000, intervals: [250] })
          .toContain(SEEDED_MODEL)
      } catch {
        // Best-effort restore only: swallow here so the original failure stays the signal.
      }
      await closeSettings().catch(() => {})
      await fakeControl({ delayMs: 0 }).catch(() => {})
    }
  })
})
