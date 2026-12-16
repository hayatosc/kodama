/**
 * Hash deep-links (§8): a direct load at /#settings/usage opens the always-mounted settings
 * dialog straight on the usage section (region 使用量の集計）; closing via 設定を閉じる
 * replaces the URL with /; a direct load at the agent-detail hash captured from the agents
 * table link opens settings on that agent (heading Kodama); and Ctrl+clicking the Kodama
 * name link opens a new tab at the detail URL while the original page stays on the table
 * (§8.1 real link semantics). Standalone under playwright.config.ts (KODAMA_E2E_SUITE=full) via e2e/boot.ts.
 *
 * @module
 */
import { expect, test, type Page } from '@playwright/test'
import { ensureWorkspace, fakeControl, waitIdle, waitTranscriptLoaded } from '../../boot.ts'

const AGENT_DETAIL_HREF =
  /^\/#settings\/agents\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

test.describe.serial('§8 Hash routing, §9 recovery/contracts, keyboard journeys', () => {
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

  test('Hash deep-links: section direct open and agent-detail direct open', async () => {
    const settingsButton = page.getByRole('button', { name: '設定', exact: true })
    // The settings dialog is identified by the settings nav it contains; other dialogs
    // (hidden alertdialogs) may linger in the DOM, so visibility is asserted, not detachment.
    const settingsDialog = page
      .locator('dialog')
      .filter({ has: page.locator('nav[aria-label="設定の項目"]') })
    const agentsRegion = page.getByRole('region', { name: 'エージェント一覧' })
    const agentsTable = agentsRegion.getByRole('table')
    const kodamaLink = agentsTable
      .getByRole('row')
      .filter({ hasText: 'assistant' })
      .getByRole('link', { name: 'Kodama', exact: true })
    let popup: Page | undefined

    try {
      // 1. Fresh seeded stack. goto /#settings/usage directly (full load at that URL).
      await page.goto('/#settings/usage')
      await expect(settingsDialog).toBeVisible()
      await expect(page.getByRole('region', { name: '使用量の集計' })).toBeVisible()
      await expect
        .poll(() => new URL(page.url()).hash, { timeout: 30_000, intervals: [250] })
        .toBe('#settings/usage')

      // 2. Close via 設定を閉じる. Then capture an agent id from the agents table link href and goto the detail hash directly.
      await settingsDialog.getByRole('button', { name: '設定を閉じる' }).click()
      await expect(settingsDialog).toBeHidden()
      // Direct-link close replaces the URL to / instead of leaving the #settings… hash (§8).
      await expect
        .poll(() => new URL(page.url()).hash, { timeout: 30_000, intervals: [250] })
        .toBe('')
      expect(new URL(page.url()).pathname).toBe('/')
      await settingsButton.click()
      await expect(settingsDialog).toBeVisible()
      await expect(agentsRegion).toBeVisible()
      await expect(kodamaLink).toBeVisible()
      await expect(kodamaLink).toHaveAttribute('href', AGENT_DETAIL_HREF)
      const detailHref = await kodamaLink.getAttribute('href')
      if (detailHref === null) throw new Error('Kodama agent link href missing')
      await page.goto(detailHref)
      await expect(settingsDialog).toBeVisible()
      await expect(
        settingsDialog.getByRole('heading', { name: 'Kodama', exact: true }),
      ).toBeVisible()

      // 3. Modified-click variant: Ctrl+click the Kodama name link in the agents table.
      await settingsDialog
        .getByRole('button', { name: 'エージェントの一覧へ戻る', exact: true })
        .click()
      await expect(agentsRegion).toBeVisible()
      await expect(kodamaLink).toBeVisible()
      // Context-level 'page' event: pages from browser.newPage() may not surface 'popup'
      // on the opener in headless Chromium (observed timeout in the full run).
      const popupPromise = page.context().waitForEvent('page')
      await kodamaLink.click({ modifiers: ['Control'] })
      const popupPage: Page = await popupPromise
      popup = popupPage
      await expect
        .poll(() => popupPage.url(), { timeout: 30_000, intervals: [250] })
        .toContain(detailHref)
      const popupDialog = popupPage
        .locator('dialog')
        .filter({ has: popupPage.locator('nav[aria-label="設定の項目"]') })
      await expect(popupDialog.getByRole('heading', { name: 'Kodama', exact: true })).toBeVisible()
      // The original page stays on the agents table; the modified click must not navigate it (§8.1).
      await expect(agentsRegion).toBeVisible()
      await expect
        .poll(() => new URL(page.url()).hash, { timeout: 30_000, intervals: [250] })
        .toBe('#settings/agents')

      // 4. Check failure conditions: deep-link landing on a wrong section, close leaving a
      // #settings… hash for direct-link entry, or modified-click navigating the same tab —
      // covered by the assertions above.
    } finally {
      // Close the extra tab from the modified click, then leave a clean workspace root.
      await popup?.close().catch(() => {})
      if (await settingsDialog.isVisible().catch(() => false)) {
        await page.keyboard.press('Escape').catch(() => {})
        await expect(settingsDialog)
          .toBeHidden()
          .catch(() => {})
      }
      await page.goto('/').catch(() => {})
      await fakeControl({ delayMs: 0 }).catch(() => {})
    }
  })
})
