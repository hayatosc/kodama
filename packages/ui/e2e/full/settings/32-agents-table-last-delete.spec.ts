/**
 * Agents table (§8.1): the エージェント一覧 table shows columns 名前/状態/設定/更新/操作; the
 * Kodama row links to /#settings/agents/{uuid}, shows slug assistant, status 稼働中, a
 * 1 / 1-style 設定 cell, and only the 一時停止/アーカイブ actions; the dedicated Memory row
 * shows システム with no action buttons. The last working agent has no 削除 button
 * (absence-only per SPEC §12 S14). Standalone under playwright.config.ts (KODAMA_E2E_SUITE=full) via
 * e2e/boot.ts.
 *
 * @module
 */
import { expect, test, type Page } from '@playwright/test'
import { ensureWorkspace, fakeControl, waitIdle, waitTranscriptLoaded } from '../../boot.ts'

const AGENT_DETAIL_HREF =
  /^\/#settings\/agents\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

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

  test('Agents table content and last-agent delete absence', async () => {
    const settingsButton = page.getByRole('button', { name: '設定', exact: true })
    const settingsNav = page.getByRole('navigation', { name: '設定の項目' })
    // The settings dialog is identified by the settings nav it contains; other dialogs
    // (hidden alertdialogs) may linger in the DOM, so visibility is asserted, not detachment.
    const settingsDialog = page
      .locator('dialog')
      .filter({ has: page.locator('nav[aria-label="設定の項目"]') })
    const agentsRegion = page.getByRole('region', { name: 'エージェント一覧' })
    const agentsTable = agentsRegion.getByRole('table')
    const kodamaRow = agentsTable.getByRole('row').filter({ hasText: 'assistant' })
    const memoryRow = agentsTable.getByRole('row').filter({ hasText: 'システム' })

    try {
      // 1. Fresh seeded stack. Open 設定 → エージェント. Inspect region エージェント一覧 table.
      await settingsButton.click()
      await expect(settingsDialog).toBeVisible()
      await settingsNav.getByRole('button', { name: 'エージェント', exact: true }).click()
      await expect(agentsRegion).toBeVisible()
      await expect(agentsTable).toBeVisible()
      const headerTexts = (await agentsTable.getByRole('columnheader').allTextContents()).map(
        (text) => text.trim(),
      )
      expect(headerTexts).toEqual(['名前', '状態', '設定', '更新', '操作'])
      await expect(kodamaRow).toHaveCount(1)
      await expect(memoryRow).toHaveCount(1)

      const kodamaLink = kodamaRow.getByRole('link', { name: 'Kodama', exact: true })
      await expect(kodamaLink).toBeVisible()
      await expect(kodamaLink).toHaveAttribute('href', AGENT_DETAIL_HREF)
      const kodamaNameCell = kodamaRow.getByRole('cell').nth(0)
      await expect(kodamaNameCell).toContainText('Kodama')
      await expect(kodamaNameCell).toContainText('assistant')
      await expect(kodamaRow.getByRole('cell').nth(1)).toHaveText('稼働中')
      // 設定 cell shows applied / desired; poll its shape and tolerate a transient
      // pending （適用待ち） suffix instead of demanding the bare 1 / 1 string immediately.
      const kodamaSettingsCell = kodamaRow.getByRole('cell').nth(2)
      await expect
        .poll(
          async () => {
            const text = ((await kodamaSettingsCell.textContent().catch(() => '')) ?? '').trim()
            // Any equal applied/desired pair: shared serial runs bump versions well past 1.
            return /^(\d+) \/ \1(（適用待ち）)?$/.test(text) ? text : ''
          },
          { timeout: 30_000, intervals: [250] },
        )
        .not.toBe('')
      // Hidden pause/archive alertdialogs inside the row reuse these button names, so the
      // visible row actions are the first matches (the triggers precede the dialogs in DOM order).
      await expect(
        kodamaRow.getByRole('button', { name: '一時停止', exact: true }).first(),
      ).toBeVisible()
      await expect(
        kodamaRow.getByRole('button', { name: 'アーカイブ', exact: true }).first(),
      ).toBeVisible()
      await expect(kodamaRow.getByRole('button', { name: '再開', exact: true })).toHaveCount(0)
      await expect(kodamaRow.getByRole('button', { name: '復元', exact: true })).toHaveCount(0)

      const memoryLink = memoryRow.getByRole('link', { name: 'Memory agent', exact: true })
      await expect(memoryLink).toBeVisible()
      await expect(memoryLink).toHaveAttribute('href', AGENT_DETAIL_HREF)
      const memoryNameCell = memoryRow.getByRole('cell').nth(0)
      await expect(memoryNameCell).toContainText('Memory agent')
      await expect(memoryNameCell).toContainText('システム')
      await expect(memoryRow.getByRole('cell').nth(1)).toHaveText('稼働中')
      await expect(memoryRow.getByRole('button')).toHaveCount(0)

      // 2. Assert delete-button presence/absence only (SPEC §8.1 sanctions asserting absence only for the last working agent, §12 S14). Do not assert any explanatory text — none observed.
      await expect(kodamaRow.getByRole('button', { name: '削除', exact: true })).toHaveCount(0)
      await expect(memoryRow.getByRole('button', { name: '削除', exact: true })).toHaveCount(0)

      // 3. Check failure conditions: columns/order differing, dedicated row gaining lifecycle
      // actions, a 削除 button appearing for the last working agent, or a name link href not
      // matching #settings/agents/{id} — covered by the assertions above.
    } finally {
      // Close the settings dialog (Escape) so later serial tests start clean.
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
