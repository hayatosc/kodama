import { expect, test, type Browser, type BrowserContext, type Page } from '@playwright/test'
import {
  advanceServerClock,
  ensureWorkspace,
  fakeControl,
  fakeState,
  userPillCount,
  waitIdle,
  waitTranscriptLoaded,
} from '../../support/boot.ts'

const SEEDED_KEY = 'sk-fake-e2e-key-0123456789'
const SLUG = 'probeclock116'
const DISPLAY_NAME = 'ProbeClock116'
const MESSAGE = '[e2e:create] ProbeClock116 | probeclock116'
const HEADING = 'create_agent の実行に承認が必要です'
const EXPIRED_TOAST = '期限切れのため操作は反映されませんでした'
const OFFSET_PLUS_25H_MS = 90_000_000

test.describe.serial('5. Conversation - approvals (server clock seam)', () => {
  let page: Page
  let browserRef: Browser
  const pageErrors: string[] = []

  test.beforeAll(async ({ browser }) => {
    test.setTimeout(900_000)
    browserRef = browser
    page = await browser.newPage()
    page.on('pageerror', (error) => {
      pageErrors.push(String(error))
    })
    await page.setViewportSize({ width: 1280, height: 800 })
    await ensureWorkspace(page, SEEDED_KEY)
    await waitTranscriptLoaded(page)
    await waitIdle(page)
    await fakeControl({ delayMs: 0, chunkDelayMs: 0, failNext401: 0 })
  })

  test.afterAll(async () => {
    await page.close()
  })

  test('SERVER APPROVAL EXPIRY via dev clock offset + agents restart (unblocks 103)', async () => {
    test.setTimeout(900_000)
    const composer = page.getByRole('textbox', { name: 'Kodamaにメッセージ', exact: true })
    const sidebarNav = page.getByRole('navigation', { name: 'エージェント' })
    const probeSidebarButton = sidebarNav
      .getByRole('link')
      .filter({ hasText: DISPLAY_NAME })
      .filter({ hasNotText: 'メイン' })
    const card = page.locator('[data-slot="approval-request"]').filter({ hasText: SLUG })
    const cardHeading = card.getByRole('heading', { name: HEADING })
    const denyButton = card.getByRole('button', { name: '拒否', exact: true })
    const approveButton = card.getByRole('button', { name: '承認', exact: true })
    const expiredToast = page.getByText(EXPIRED_TOAST, { exact: true })
    const settingsButton = page.getByRole('button', { name: '設定', exact: true })
    const settingsNav = page.getByRole('navigation', { name: '設定の項目' })
    const settingsDialog = page
      .locator('dialog')
      .filter({ has: page.locator('nav[aria-label="設定の項目"]') })
    const agentsRegion = page.getByRole('region', { name: 'エージェント一覧' })
    const agentsTable = agentsRegion.getByRole('table')
    const probeRow = agentsTable.getByRole('row').filter({ hasText: SLUG })
    const probeNameRow = agentsTable.getByRole('row').filter({ hasText: DISPLAY_NAME })
    const kodamaRow = agentsTable.getByRole('row').filter({ hasText: 'assistant' })
    const bPageErrors: string[] = []
    let contextB: BrowserContext | undefined
    let pageB: Page | undefined
    let cleaned = false
    let needsRestore = false
    const pillsBefore = await userPillCount(page, SLUG)
    const callsBefore = (await fakeState()).calls.length
    let callsAfterBaseline = callsBefore

    try {
      await composer.fill(MESSAGE)
      await composer.press('Enter')
      await expect
        .poll(async () => userPillCount(page, SLUG), { timeout: 30_000, intervals: [250] })
        .toBe(pillsBefore + 1)
      await waitIdle(page)
      expect(await userPillCount(page, SLUG)).toBe(pillsBefore + 1)
      await expect(composer).toBeEnabled()
      await expect(card).toBeVisible({ timeout: 30_000 })
      await expect(cardHeading).toBeVisible()
      await expect(card).toContainText('New agent: model openai/gpt-6-luna')
      await expect(card.locator('pre')).toContainText('"displayName": "ProbeClock116"')
      await expect(card.locator('pre')).toContainText('"slug": "probeclock116"')
      await expect
        .poll(
          async () => {
            const text = ((await card.textContent().catch(() => '')) ?? '').trim()
            return /期限 \d{1,2}\/\d{1,2} \d{2}:\d{2}/.test(text) ? text : ''
          },
          { timeout: 30_000, intervals: [250] },
        )
        .not.toBe('')
      await expect(denyButton).toBeEnabled()
      await expect(approveButton).toBeEnabled()
      await expect
        .poll(
          async () => {
            const value = await card
              .locator('time')
              .getAttribute('datetime')
              .catch(() => null)
            return value !== null && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/.test(value) ? value : ''
          },
          { timeout: 30_000, intervals: [250] },
        )
        .not.toBe('')
      const expiresAtIso = (await card.locator('time').getAttribute('datetime')) ?? ''
      expect(expiresAtIso).not.toBe('')
      const expiresAtMs = Date.parse(expiresAtIso)
      expect(Number.isFinite(expiresAtMs)).toBe(true)
      const ttlMs = expiresAtMs - Date.now()
      expect(ttlMs).toBeGreaterThan(23 * 3_600_000)
      expect(ttlMs).toBeLessThan(25 * 3_600_000)
      callsAfterBaseline = (await fakeState()).calls.length
      await expect(probeSidebarButton).toHaveCount(0)
      await expect(page.getByText('エージェントに接続できません')).toHaveCount(0)

      const advanceStart = Date.now()
      needsRestore = true
      await advanceServerClock(OFFSET_PLUS_25H_MS)
      test.info().annotations.push({
        type: '116-clock-restart',
        description:
          'advance +90000000ms resolved in ' +
          String(Date.now() - advanceStart) +
          'ms; expiresAt=' +
          expiresAtIso,
      })

      await page.reload()
      await waitTranscriptLoaded(page)
      await waitIdle(page)
      let stalePresent = false
      try {
        await expect
          .poll(async () => card.count(), { timeout: 15_000, intervals: [250] })
          .toBeGreaterThanOrEqual(1)
        stalePresent = await card.isVisible().catch(() => false)
      } catch {
        stalePresent = false
      }
      if (stalePresent) {
        await expect(denyButton).toBeEnabled()
        await denyButton.click()
        await expect(expiredToast).toBeVisible({ timeout: 30_000 })
        await expect.poll(async () => card.count(), { timeout: 30_000, intervals: [250] }).toBe(0)
        await expect(page.getByText('すでに拒否されています')).toHaveCount(0)
        await expect(page.getByText('すでに承認されています')).toHaveCount(0)
        await expect(page.getByText('承認・拒否を反映できませんでした')).toHaveCount(0)
        await waitIdle(page)
        test.info().annotations.push({
          type: '116-stale-card-shape',
          description:
            'toast-branch: card still present after reload under +25h offset; deny click returned expired toast; expiresAt=' +
            expiresAtIso +
            ' offsetMs=90000000',
        })
      } else {
        test.info().annotations.push({
          type: '116-stale-card-shape',
          description:
            'gone-branch: card absent after reload under +25h offset (server pending list excludes it); expired-toast leg unreachable this run and NOT claimed; persistence-after-restore leg below is the discriminating proof; expiresAt=' +
            expiresAtIso +
            ' offsetMs=90000000',
        })
        await page.reload()
        await waitTranscriptLoaded(page)
        await waitIdle(page)
        await expect.poll(async () => card.count(), { timeout: 60_000, intervals: [250] }).toBe(0)
      }

      const contextBLocal = await browserRef.newContext({
        viewport: { width: 1280, height: 800 },
      })
      contextB = contextBLocal
      const freshPage = await contextBLocal.newPage()
      pageB = freshPage
      freshPage.on('pageerror', (error) => {
        bPageErrors.push(String(error))
      })
      const cardB = freshPage.locator('[data-slot="approval-request"]').filter({ hasText: SLUG })
      const probeSidebarButtonB = freshPage
        .getByRole('navigation', { name: 'エージェント' })
        .getByRole('link')
        .filter({ hasText: DISPLAY_NAME })
        .filter({ hasNotText: 'メイン' })
      await freshPage.goto('/')
      await waitTranscriptLoaded(freshPage)
      await waitIdle(freshPage)
      await expect.poll(async () => cardB.count(), { timeout: 60_000, intervals: [250] }).toBe(0)
      await expect
        .poll(async () => probeSidebarButtonB.count(), { timeout: 30_000, intervals: [250] })
        .toBe(0)

      const restoreStart = Date.now()
      await advanceServerClock(0)
      needsRestore = false
      test.info().annotations.push({
        type: '116-clock-restart',
        description: 'restore offset 0 resolved in ' + String(Date.now() - restoreStart) + 'ms',
      })
      await pageB.reload()
      await waitTranscriptLoaded(pageB)
      await waitIdle(pageB)
      await expect.poll(async () => cardB.count(), { timeout: 60_000, intervals: [250] }).toBe(0)
      await page.reload()
      await waitTranscriptLoaded(page)
      await waitIdle(page)
      await expect.poll(async () => card.count(), { timeout: 60_000, intervals: [250] }).toBe(0)
      expect(await userPillCount(page, SLUG)).toBe(pillsBefore + 1)
      await expect(composer).toBeEnabled()
      await expect(page.getByText('エージェントに接続できません')).toHaveCount(0)
      test.info().annotations.push({
        type: '116-fake-calls',
        description:
          'fake calls before=' +
          String(callsBefore) +
          ' afterBaseline=' +
          String(callsAfterBaseline) +
          ' final=' +
          String((await fakeState().catch(() => null))?.calls.length ?? -1) +
          '; expiresAt=' +
          expiresAtIso,
      })

      await settingsButton.click()
      await expect(settingsDialog).toBeVisible()
      await settingsNav.getByRole('button', { name: 'エージェント', exact: true }).click()
      await expect(agentsRegion).toBeVisible()
      await expect(agentsTable).toHaveAttribute('aria-busy', 'false')
      await expect(kodamaRow).toHaveCount(1)
      await expect
        .poll(
          async () =>
            (await probeRow.count()) +
            (await probeNameRow.count()) +
            (await probeSidebarButton.count()),
          { timeout: 60_000, intervals: [500] },
        )
        .toBe(0)
      await page.keyboard.press('Escape')
      await expect(settingsDialog).toBeHidden()
      await fakeControl({ delayMs: 0, chunkDelayMs: 0, failNext401: 0 })
      cleaned = true
      expect(pageErrors).toEqual([])
      expect(bPageErrors).toEqual([])
    } finally {
      try {
        if (needsRestore) {
          await advanceServerClock(0).catch(() => {})
          needsRestore = false
        }
      } catch {}
      try {
        if (pageB !== undefined) {
          await pageB.close().catch(() => {})
          pageB = undefined
        }
        if (contextB !== undefined) {
          await contextB.close().catch(() => {})
          contextB = undefined
        }
      } catch {}
      try {
        if (await settingsDialog.isVisible().catch(() => false)) {
          await page.keyboard.press('Escape').catch(() => {})
          await expect(settingsDialog)
            .toBeHidden({ timeout: 30_000 })
            .catch(() => {})
        }
        if (
          (await card.count().catch(() => 0)) > 0 &&
          (await denyButton.isEnabled().catch(() => false))
        ) {
          await denyButton.click()
          await expect.poll(async () => card.count(), { timeout: 30_000, intervals: [250] }).toBe(0)
          await waitIdle(page, 60_000).catch(() => {})
        }
      } catch {}
      await fakeControl({ delayMs: 0, chunkDelayMs: 0, failNext401: 0 }).catch(() => {})
    }
    expect(cleaned).toBe(true)
    await expect(card).toHaveCount(0)
  })
})
