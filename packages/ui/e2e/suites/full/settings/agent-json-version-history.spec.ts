import { expect, test, type Page } from '@playwright/test'
import {
  ensureWorkspace,
  fakeControl,
  waitIdle,
  waitTranscriptLoaded,
} from '../../../support/boot.ts'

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

    let originalJson = ''

    const restoreOriginalAsNewVersion = async (): Promise<void> => {
      if (originalJson === '') return
      if (!(await settingsDialog.isVisible().catch(() => false))) {
        await settingsButton.click()
        await expect(settingsDialog).toBeVisible({ timeout: 30_000 })
      }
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
      await settingsButton.click()
      await expect(settingsDialog).toBeVisible()
      await settingsNav.getByRole('button', { name: 'エージェント', exact: true }).click()
      await expect(agentsRegion).toBeVisible()
      await agentsRegion.getByRole('link', { name: 'Kodama', exact: true }).click()
      await expect
        .poll(async () => headingVersion(), { timeout: 30_000, intervals: [250] })
        .toBeGreaterThan(0)
      const initialVersion = await headingVersion()
      await expect(headingFor(initialVersion)).toBeVisible({ timeout: 30_000 })
      await expect(appliedParagraph).toHaveText(
        '適用済み ' + String(initialVersion) + ' / 最新 ' + String(initialVersion),
      )
      await expect(
        settingsDialog.getByRole('textbox', { name: 'エージェントへの指示' }),
      ).toBeVisible()
      await expect(jsonBox).toHaveCount(0)
      await settingsDialog.getByRole('button', { name: 'JSONで編集' }).click()
      await expect(jsonBox).toBeVisible()
      await expect(memoBox).toBeVisible()
      await expect(memoBox).toHaveValue('')
      await expect(saveButton).toBeDisabled()
      await expect(reloadButton).toBeDisabled()
      originalJson = await jsonBox.inputValue()
      expect(originalJson).toContain('"description": "General-purpose assistant."')
      expect(jsonParses(originalJson)).toBe(true)
      const historyTable = historyRegion.getByRole('table')
      await expect(historyTable).toBeVisible()
      const headerTexts = (await historyTable.getByRole('columnheader').allTextContents()).map(
        (text) => text.trim(),
      )
      expect(headerTexts).toEqual(['バージョン', '日時', '変更元', 'メモ', '戻す'])
      const createRow = historyRegion.getByRole('row').filter({ hasText: 'エージェントを作成' })
      await expect(createRow).toHaveCount(1)
      await expect(createRow.getByRole('cell').nth(0)).toHaveText('1', { useInnerText: true })
      await expect(createRow.getByRole('cell').nth(2)).toHaveText('手動', { useInnerText: true })
      await expect(createRow.getByRole('cell').nth(3)).toHaveText('エージェントを作成', {
        useInnerText: true,
      })
      if (initialVersion === 1) {
        await expect(createRow.getByRole('cell').nth(4)).toHaveText('')
      }

      await memoBox.fill(MEMO_PROBE)
      await expect(saveButton).toBeDisabled()
      await expect(reloadButton).toBeDisabled()
      await jsonBox.click()
      await page.keyboard.press('Control+End')
      await page.keyboard.press(' ')
      await expect
        .poll(async () => jsonBox.inputValue(), { timeout: 30_000, intervals: [250] })
        .toBe(originalJson + ' ')
      await expect(saveButton).toBeEnabled()
      await expect(reloadButton).toBeEnabled()
      await reloadButton.click()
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
      await expect(headingFor(initialVersion + 1)).toBeVisible({ timeout: 30_000 })
      await expect(appliedParagraph).toHaveText(
        '適用済み ' + String(initialVersion + 1) + ' / 最新 ' + String(initialVersion + 1),
      )
      const descRow = historyRegion.getByRole('row').filter({ hasText: MEMO_DESC })
      await expect(descRow).toBeVisible({ timeout: 30_000 })
      await expect(descRow.getByRole('cell').nth(0)).toHaveText(String(initialVersion + 1), {
        useInnerText: true,
      })
      await expect(descRow.getByRole('cell').nth(2)).toHaveText('手動', { useInnerText: true })
      await expect(descRow.getByRole('cell').nth(3)).toHaveText(MEMO_DESC, { useInnerText: true })
      await expect(descRow.getByRole('cell').nth(4)).toHaveText('')
      await expect(saveButton).toBeDisabled()
      await expect(reloadButton).toBeDisabled()

      const version1Rollback = historyRegion
        .getByRole('row')
        .filter({ hasText: 'エージェントを作成' })
        .getByRole('button', { name: 'この内容に戻す', exact: true })
      await expect(version1Rollback).toBeEnabled()
      await version1Rollback.click()
      const confirmation = page.getByRole('alertdialog', {
        name: 'バージョン 1 の設定に戻しますか？',
      })
      await expect(confirmation).toContainText('説明')
      await confirmation.getByRole('button', { name: 'キャンセル' }).click()
      await expect(confirmation).toBeHidden()
      await expect(headingFor(initialVersion + 1)).toBeVisible()
      await version1Rollback.click()
      await confirmation.getByRole('button', { name: '設定を戻す' }).click()
      await expect(headingFor(initialVersion + 2)).toBeVisible({ timeout: 30_000 })
      await expect(historyRegion.getByText('バージョン 1 の内容を復元')).toBeVisible()
      await expectVersionConsistent()
      await expect(jsonBox).not.toHaveValue(new RegExp(DESC_PROBE))
      await expect(jsonBox).toBeVisible()
      expect(jsonParses(await jsonBox.inputValue())).toBe(true)
      await expect(saveButton).toBeDisabled()
      await expect(reloadButton).toBeDisabled()
      expect(pageErrors).toEqual([])
      await expect(page.getByText('エージェントに接続できません')).toHaveCount(0)

      expect(pageErrors).toEqual([])
    } finally {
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
