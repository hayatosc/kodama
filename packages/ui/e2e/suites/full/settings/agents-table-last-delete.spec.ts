import { expect, test, type Page } from '@playwright/test'
import {
  ensureWorkspace,
  fakeControl,
  waitIdle,
  waitTranscriptLoaded,
} from '../../../support/boot.ts'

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
    const settingsDialog = page
      .locator('dialog')
      .filter({ has: page.locator('nav[aria-label="設定の項目"]') })
    const agentsRegion = page.getByRole('region', { name: 'エージェント一覧' })
    const agentsTable = agentsRegion.getByRole('table')
    const kodamaRow = agentsTable.getByRole('row').filter({ hasText: 'assistant' })
    const memoryRow = agentsTable.getByRole('row').filter({ hasText: 'システム' })

    try {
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
      const kodamaSettingsCell = kodamaRow.getByRole('cell').nth(2)
      await expect
        .poll(
          async () => {
            const text = ((await kodamaSettingsCell.textContent().catch(() => '')) ?? '').trim()
            return /^(\d+) \/ \1(（適用待ち）)?$/.test(text) ? text : ''
          },
          { timeout: 30_000, intervals: [250] },
        )
        .not.toBe('')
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

      await expect(kodamaRow.getByRole('button', { name: '削除', exact: true })).toHaveCount(0)
      await expect(memoryRow.getByRole('button', { name: '削除', exact: true })).toHaveCount(0)
    } finally {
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
