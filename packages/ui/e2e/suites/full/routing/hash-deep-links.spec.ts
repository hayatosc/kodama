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

  test('settings can close while the first panel loads and recover from a failed download', async () => {
    const release = Promise.withResolvers<void>()
    const panel = (url: URL) => url.pathname.endsWith('/AgentsPanel.svelte')
    const settings = page.getByRole('button', { name: '設定', exact: true })
    const menu = page.getByRole('navigation', { name: '設定の項目' })
    let requested = false
    let hold = false
    await page.route(
      panel,
      async (route) => {
        requested = true
        if (!hold) return route.continue()
        await release.promise
        await route.abort('failed')
      },
      { times: 1 },
    )
    try {
      await page.reload({ waitUntil: 'domcontentloaded' })
      await waitTranscriptLoaded(page)
      await expect(settings).toBeVisible()
      expect(requested).toBe(false)
      hold = true
      await settings.click()
      await expect(menu).toBeVisible()
      await expect.poll(() => requested).toBe(true)
      await page.keyboard.press('Escape')
      await expect(menu).toBeHidden()
    } finally {
      release.resolve()
    }
    await settings.click()
    await expect(page.getByText('設定画面を読み込めませんでした')).toBeVisible()
    await page.getByRole('button', { name: '再読み込み', exact: true }).click()
    await expect(page.getByRole('region', { name: 'エージェント一覧' })).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(menu).toBeHidden()
  })

  test('a settings panel that fails to download twice recovers by reloading the page', async () => {
    await page.route(
      (url) => url.pathname.endsWith('/AgentsPanel.svelte'),
      (route) => route.abort('failed'),
      { times: 2 },
    )
    await page.reload({ waitUntil: 'domcontentloaded' })
    await waitTranscriptLoaded(page)
    await page.getByRole('button', { name: '設定', exact: true }).click()
    await page.getByRole('button', { name: '再読み込み', exact: true }).click()
    await page.getByRole('button', { name: 'ページを読み直す', exact: true }).click()
    await expect(page.getByRole('region', { name: 'エージェント一覧' })).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(page.getByRole('navigation', { name: '設定の項目' })).toBeHidden()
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
      .filter({ hasText: 'Kodama' })
      .getByRole('link', { name: 'Kodama', exact: true })
    let popup: Page | undefined

    try {
      await page.goto('/#settings/usage')
      await expect(settingsDialog).toBeVisible()
      await expect(settingsDialog.getByLabel('期間のプリセット')).toBeVisible()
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
