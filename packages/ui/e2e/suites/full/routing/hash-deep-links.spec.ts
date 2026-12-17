import { expect, test, type Page } from '@playwright/test'
import {
  ensureWorkspace,
  fakeControl,
  waitIdle,
  waitTranscriptLoaded,
} from '../../../support/boot.ts'

const AGENT_PATHNAME = /^\/agents\/[A-Za-z0-9_-]{22}$/
const AGENT_DETAIL_HREF =
  /^\/agents\/[A-Za-z0-9_-]{22}#settings\/agents\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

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
      await page.goto('/#settings/usage')
      await expect(settingsDialog).toBeVisible()
      await expect(page.getByRole('region', { name: '使用量の集計' })).toBeVisible()
      await expect
        .poll(() => new URL(page.url()).hash, { timeout: 30_000, intervals: [250] })
        .toBe('#settings/usage')

      await settingsDialog.getByRole('button', { name: '設定を閉じる' }).click()
      await expect(settingsDialog).toBeHidden()
      await expect
        .poll(() => new URL(page.url()).hash, { timeout: 30_000, intervals: [250] })
        .toBe('')
      await expect
        .poll(() => new URL(page.url()).pathname, { timeout: 30_000, intervals: [250] })
        .toMatch(AGENT_PATHNAME)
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

      await settingsDialog
        .getByRole('button', { name: 'エージェントの一覧へ戻る', exact: true })
        .click()
      await expect(agentsRegion).toBeVisible()
      await expect(kodamaLink).toBeVisible()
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
      await expect(agentsRegion).toBeVisible()
      await expect
        .poll(() => new URL(page.url()).hash, { timeout: 30_000, intervals: [250] })
        .toBe('#settings/agents')
    } finally {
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
