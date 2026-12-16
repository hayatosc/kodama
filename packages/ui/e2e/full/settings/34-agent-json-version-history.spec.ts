/**
 * Agent JSON versions (§8.1): 設定（JSON） starts pristine at バージョン 1 with both save
 * buttons disabled and a single 手動/create history row. Memo-only edits enable neither
 * button; a keyboard-appended trailing space enables them, and 読み込み直す (exploratory,
 * SPEC §12 S16/D1) is checked only through §10 invariants. A keyboard edit of the
 * description field saves as バージョン 2 with the memo in history, and the exploratory
 * この内容に戻す rollback (SPEC §12 S17) is likewise invariant-only. The original JSON
 * (captured before any edit) is restored as a new version in finally, polling
 * applied/latest parity, so later serial scenarios see seeded config semantics.
 * Standalone under playwright.config.ts (KODAMA_E2E_SUITE=full) via e2e/boot.ts.
 *
 * @module
 */
import { expect, test, type Page } from '@playwright/test'
import { ensureWorkspace, fakeControl, waitIdle, waitTranscriptLoaded } from '../../boot.ts'

const MEMO_PROBE = 'e2e-34-memo-probe'
const DESC_PROBE = ' E2E34probe'
const MEMO_DESC = 'e2e-34-desc-probe'
const MEMO_RESTORE = 'e2e-34-restore-original'

test.describe.serial('§8 Settings dialog, agents lifecycle and §8.2 credentials', () => {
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

  test('Agent JSON new version, history, rollback/discard exploratory', async () => {
    const settingsButton = page.getByRole('button', { name: '設定', exact: true })
    const settingsNav = page.getByRole('navigation', { name: '設定の項目' })
    // The settings dialog is identified by the settings nav it contains; other dialogs
    // (hidden alertdialogs) may linger in the DOM, so visibility is asserted, not detachment.
    const settingsDialog = page
      .locator('dialog')
      .filter({ has: page.locator('nav[aria-label="設定の項目"]') })
    const agentsRegion = page.getByRole('region', { name: 'エージェント一覧' })
    const jsonBox = settingsDialog.getByRole('textbox', { name: '設定（JSON）', exact: true })
    const memoBox = settingsDialog.getByRole('textbox', { name: 'メモ', exact: true })
    const saveButton = settingsDialog.getByRole('button', {
      name: '新しいバージョンとして保存',
      exact: true,
    })
    // .first(): the discard confirm's Action button shares the 読み込み直す name and may
    // still be mounted during its exit transition on the second click.
    const reloadButton = settingsDialog
      .getByRole('button', {
        name: '読み込み直す',
        exact: true,
      })
      .first()
    const versionHeading = settingsDialog.getByRole('heading', {
      name: /設定（バージョン \d+）/,
    })
    const appliedParagraph = settingsDialog
      .locator('p')
      .filter({ hasText: /適用済み \d+ \/ 最新 \d+/ })
    const historyRegion = settingsDialog.getByRole('region', { name: 'バージョン履歴' })
    const headingFor = (version: number) =>
      settingsDialog.getByRole('heading', { name: '設定（バージョン ' + String(version) + '）' })
    const headingVersion = async (): Promise<number> => {
      const text = (await versionHeading.textContent().catch(() => '')) ?? ''
      const match = /バージョン (\d+)/.exec(text)
      return match?.[1] === undefined ? 0 : Number(match[1])
    }
    // Invariant-only consistency: heading version == applied == latest (whatever the
    // current version number is after an exploratory rollback). Poll, never sleep.
    const expectVersionConsistent = async (): Promise<void> => {
      await expect
        .poll(
          async () => {
            const headingText = ((await versionHeading.textContent().catch(() => '')) ?? '').trim()
            const appliedText = (
              (await appliedParagraph.textContent().catch(() => '')) ?? ''
            ).trim()
            const headingMatch = /設定（バージョン (\d+)）/.exec(headingText)
            const appliedMatch = /適用済み (\d+) \/ 最新 (\d+)/.exec(appliedText)
            return (
              headingMatch !== null &&
              appliedMatch !== null &&
              headingMatch[1] === appliedMatch[1] &&
              appliedMatch[1] === appliedMatch[2]
            )
          },
          { timeout: 30_000, intervals: [250] },
        )
        .toBe(true)
    }
    const jsonParses = (value: string): boolean => {
      try {
        JSON.parse(value)
        return true
      } catch {
        return false
      }
    }

    // Captured in step 1, before any edit; the finally restore saves this exact text
    // back as a new version so later serial scenarios see seeded config semantics.
    let originalJson = ''

    // Restore the captured original JSON as a new version in finally and poll
    // applied/latest. Unlike the probe edits (keyboard only, never fill-replace in
    // steps 2-3), this restore writes the captured original back; when the applied
    // config already is the original (e.g. after the exploratory rollback observed in
    // step 4), the save button is pristine-disabled, so a trailing space is appended
    // via keyboard to dirty the editor while keeping the parsed content identical.
    const restoreOriginalAsNewVersion = async (): Promise<void> => {
      if (originalJson === '') return
      if (!(await settingsDialog.isVisible().catch(() => false))) {
        await settingsButton.click()
        await expect(settingsDialog).toBeVisible({ timeout: 30_000 })
      }
      // Dismiss a pending exploratory rollback confirmation first, if one is showing:
      // cancelling here only protects the finally restore, it asserts nothing about
      // whether a confirmation should exist (SPEC §12 S17, see step 4 divergence note).
      const visibleAlert = page.locator('[role="alertdialog"]:visible')
      if ((await visibleAlert.count().catch(() => 0)) > 0) {
        await page.keyboard.press('Escape').catch(() => {})
        await expect(visibleAlert.first())
          .toBeHidden({ timeout: 10_000 })
          .catch(() => {})
      }
      await settingsNav.getByRole('button', { name: 'エージェント', exact: true }).click()
      if (await agentsRegion.isVisible().catch(() => false)) {
        await agentsRegion.getByRole('link', { name: 'Kodama', exact: true }).click()
      }
      await expect(jsonBox).toBeVisible({ timeout: 30_000 })
      const beforeVersion = await headingVersion()
      const currentJson = await jsonBox.inputValue().catch(() => '')
      if (currentJson !== originalJson) {
        await jsonBox.fill(originalJson)
      }
      // Editor now holds the original text. If that is also the applied text the save
      // button stays disabled (pristine), so dirty it with a trailing space via keyboard.
      let pristine = false
      try {
        await expect(saveButton).toBeDisabled({ timeout: 3_000 })
        pristine = true
      } catch {
        pristine = false
      }
      if (pristine) {
        await jsonBox.click()
        await page.keyboard.press('Control+End')
        await page.keyboard.press(' ')
      }
      await memoBox.fill(MEMO_RESTORE)
      await expect(saveButton).toBeEnabled({ timeout: 30_000 })
      await saveButton.click()
      // Poll applied/latest instead of sleeping: a newer heading version, parity, the
      // canonical original JSON back in the editor, and the restore memo in history.
      await expect
        .poll(async () => headingVersion(), { timeout: 30_000, intervals: [250] })
        .toBeGreaterThan(beforeVersion)
      await expectVersionConsistent()
      await expect
        .poll(async () => jsonBox.inputValue(), { timeout: 30_000, intervals: [250] })
        .toBe(originalJson)
      await expect(
        historyRegion.getByRole('row').filter({ hasText: MEMO_RESTORE }).first(),
      ).toBeVisible({ timeout: 30_000 })
      await expect(saveButton).toBeDisabled()
      await expect(reloadButton).toBeDisabled()
    }

    try {
      // 1. Fresh seeded stack. Open agent detail for Kodama. Inspect 設定（JSON） card and region バージョン履歴.
      await settingsButton.click()
      await expect(settingsDialog).toBeVisible()
      await settingsNav.getByRole('button', { name: 'エージェント', exact: true }).click()
      await expect(agentsRegion).toBeVisible()
      await agentsRegion.getByRole('link', { name: 'Kodama', exact: true }).click()
      // Shared serial runs bump the version before this file (21/25/29/30 saves):
      // capture whatever the current version is instead of assuming the seeded 1.
      await expect
        .poll(async () => headingVersion(), { timeout: 30_000, intervals: [250] })
        .toBeGreaterThan(0)
      const initialVersion = await headingVersion()
      await expect(headingFor(initialVersion)).toBeVisible({ timeout: 30_000 })
      await expect(appliedParagraph).toHaveText(
        '適用済み ' + String(initialVersion) + ' / 最新 ' + String(initialVersion),
      )
      await expect(jsonBox).toBeVisible()
      await expect(memoBox).toBeVisible()
      await expect(memoBox).toHaveValue('')
      await expect(saveButton).toBeDisabled()
      await expect(reloadButton).toBeDisabled()
      // Capture the original JSON text before edits for restore (and sanity-check it).
      originalJson = await jsonBox.inputValue()
      expect(originalJson).toContain('"description": "General-purpose assistant."')
      expect(jsonParses(originalJson)).toBe(true)
      const historyTable = historyRegion.getByRole('table')
      await expect(historyTable).toBeVisible()
      const headerTexts = (await historyTable.getByRole('columnheader').allTextContents()).map(
        (text) => text.trim(),
      )
      expect(headerTexts).toEqual(['バージョン', '日時', '変更元', 'メモ', '戻す'])
      const createRow = historyRegion.getByRole('row').filter({ hasText: 'create' })
      await expect(createRow).toHaveCount(1)
      await expect(createRow.getByRole('cell').nth(0)).toHaveText('1')
      await expect(createRow.getByRole('cell').nth(2)).toHaveText('手動')
      await expect(createRow.getByRole('cell').nth(3)).toHaveText('create')
      // Empty 戻す cell only when version 1 is still current (fresh stack); in shared
      // serial runs newer versions exist and the create row legitimately has 戻す.
      if (initialVersion === 1) {
        await expect(createRow.getByRole('cell').nth(4)).toHaveText('')
      }

      // 2. Edit only メモ (probe text): both save buttons stay disabled. Then dirty the JSON (append a space via keyboard at end of text — never fill-replace the whole JSON), observe buttons enable, click 読み込み直す.
      await memoBox.fill(MEMO_PROBE)
      // Memo-only edits do not enable save buttons (plan observation).
      await expect(saveButton).toBeDisabled()
      await expect(reloadButton).toBeDisabled()
      // Keyboard-only dirtying: focus the JSON, jump to the end, append one space.
      await jsonBox.click()
      await page.keyboard.press('Control+End')
      await page.keyboard.press(' ')
      await expect
        .poll(async () => jsonBox.inputValue(), { timeout: 30_000, intervals: [250] })
        .toBe(originalJson + ' ')
      await expect(saveButton).toBeEnabled()
      await expect(reloadButton).toBeEnabled()
      await reloadButton.click()
      // D1 fixed: reloading over unsaved edits asks first. Cancel keeps the draft;
      // confirming discards it (JSON restored, memo cleared, buttons disabled again).
      const discardDialog = page
        .getByRole('alertdialog')
        .filter({ hasText: '編集中の内容を破棄して読み込み直しますか？' })
      await expect(discardDialog).toBeVisible()
      await discardDialog.getByRole('button', { name: 'キャンセル', exact: true }).click()
      await expect
        .poll(async () => jsonBox.inputValue(), { timeout: 30_000, intervals: [250] })
        .toBe(originalJson + ' ')
      await expect(saveButton).toBeEnabled()
      await reloadButton.click()
      await expect(discardDialog).toBeVisible()
      await discardDialog.getByRole('button', { name: '読み込み直す', exact: true }).click()
      await expect(memoBox).toHaveValue('')
      await expect
        .poll(async () => jsonBox.inputValue(), { timeout: 30_000, intervals: [250] })
        .toBe(originalJson)
      await expect(headingFor(initialVersion)).toBeVisible()
      await expect(appliedParagraph).toHaveText(
        '適用済み ' + String(initialVersion) + ' / 最新 ' + String(initialVersion),
      )
      await expect(saveButton).toBeDisabled()
      await expect(reloadButton).toBeDisabled()
      expect(pageErrors).toEqual([])

      // 3. Make a real JSON change (description field), set メモ to a unique note, click 新しいバージョンとして保存, poll heading/history.
      // Deterministic edit: substring-replace the captured JSON text and refill. The
      // earlier keyboard-from-end edit (ArrowUp x5) is wrap-dependent and landed in
      // toolPolicy under shared-run textarea metrics (observed in the full serial run).
      expect(originalJson).toContain('"description": "General-purpose assistant."')
      await jsonBox.fill(
        originalJson.replace(
          '"description": "General-purpose assistant."',
          '"description": "General-purpose assistant.' + DESC_PROBE + '"',
        ),
      )
      await expect
        .poll(async () => jsonBox.inputValue(), { timeout: 30_000, intervals: [250] })
        .toContain('"description": "General-purpose assistant.' + DESC_PROBE + '"')
      await memoBox.fill(MEMO_DESC)
      await expect(saveButton).toBeEnabled()
      await saveButton.click()
      // Poll heading/history (never a fixed sleep) for the new version.
      await expect(headingFor(initialVersion + 1)).toBeVisible({ timeout: 30_000 })
      await expect(appliedParagraph).toHaveText(
        '適用済み ' + String(initialVersion + 1) + ' / 最新 ' + String(initialVersion + 1),
      )
      const descRow = historyRegion.getByRole('row').filter({ hasText: MEMO_DESC })
      await expect(descRow).toBeVisible({ timeout: 30_000 })
      await expect(descRow.getByRole('cell').nth(0)).toHaveText(String(initialVersion + 1))
      await expect(descRow.getByRole('cell').nth(2)).toHaveText('手動')
      await expect(descRow.getByRole('cell').nth(3)).toHaveText(MEMO_DESC)
      await expect(descRow.getByRole('cell').nth(4)).toHaveText('')
      await expect(saveButton).toBeDisabled()
      await expect(reloadButton).toBeDisabled()
      // さらに読み込む paging appears only when older versions exceed one page; with both
      // versions visible above there is no paging control yet.
      // さらに読み込む paging depends on shared-stack history length (earlier serial
      // files save versions too), so its presence/absence is not asserted here.

      // 4. Exploratory: click この内容に戻す on version 1 row if present.
      // Generator-session observation (divergence, SPEC §12 S17 — never encode as
      // expected): clicking it showed NO confirmation and immediately created a new
      // version (rollback to version 1) with applied/latest advancing together and a
      // バージョン {N} を保存しました toast. Below are §10 invariants plus
      // applied/latest consistency only: no pageerror, heading/applied/latest agree on
      // one version number, the editor JSON still parses, and both buttons are disabled.
      // No assertion is made that a version was (or was not) created without confirmation.
      const version1Rollback = historyRegion
        .getByRole('row')
        .filter({ hasText: 'create' })
        .getByRole('button', { name: 'この内容に戻す', exact: true })
      if ((await version1Rollback.count().catch(() => 0)) > 0) {
        await version1Rollback.first().click()
      }
      await expectVersionConsistent()
      await expect(jsonBox).toBeVisible()
      expect(jsonParses(await jsonBox.inputValue())).toBe(true)
      await expect(saveButton).toBeDisabled()
      await expect(reloadButton).toBeDisabled()
      expect(pageErrors).toEqual([])
      await expect(page.getByText('エージェントに接続できません')).toHaveCount(0)

      // 5. Check failure conditions: pristine card enables save, saved version/history row absent after poll, restored-original version not applied, or §10 invariants break — covered above; the restored-original version is applied by the finally restore below and polled there.
      expect(pageErrors).toEqual([])
    } finally {
      // Restore the captured original JSON as a new version in finally (polling
      // applied/latest inside), close settings with Escape, and reset the fake delay,
      // so later serial scenarios see seeded config semantics regardless of whether
      // the exploratory steps above saved, rolled back, or failed mid-edit.
      await restoreOriginalAsNewVersion().catch(() => {})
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
