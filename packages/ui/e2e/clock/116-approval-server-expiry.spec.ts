/**
 * SERVER APPROVAL EXPIRY via dev clock offset + agents restart
 * (unblocks 103) (Scenario 116 / Seam A
 * Appendix 120).
 *
 * Seam (supervisor-side, already landed; this spec only consumes
 * it): boot.ts advanceServerClock(offsetMs) writes the offset
 * trigger file under KODAMA_E2E_STATE_ROOT and polls until the
 * registry entry is newer than the write and the agents port
 * answers (bounded 180s). The serve-stack clock watcher
 * (KODAMA_E2E_CLOCK_RESTART=1, set by playwright.config.ts (KODAMA_E2E_SUITE=clock)
 * via stackConfig env) kills ONLY the agents subtree on the
 * trigger and respawns it with KODAMA_E2E_CLOCK_OFFSET_MS set;
 * persisted DO/D1 state survives and migrate re-runs idempotently.
 * The offset shifts only deferred-call timestamps server-side, so
 * a card created at offset 0 expires once the restarted server
 * clock passes its real-now+24h expiresAt, while a real browser
 * clock would still show it (the 89 UI-filter contrast).
 *
 * Why an isolated config: the offset is stack-process env, so advancing
 * it in the shared full-suite stack would expire every pending approval
 * there on next read and shift later expiry displays. This spec runs
 * ONLY under playwright.config.ts with KODAMA_E2E_SUITE=clock (UI 5180 /
 * agents 5193 / fake 4016, state .stack-state-clock, testMatch for the
 * clock directory), supervisor-run. The full-suite stack has no clock
 * watcher, so advanceServerClock was never called there; in-session
 * verification on the normal stack covered only locators and shapes: card
 * [data-slot="approval-request"] filtered by slug probeclock116,
 * heading create_agent header, slug/displayName in args pre,
 * 期限 line with <time datetime> approx real now+24h, deny/approve
 * enabled, and settings agents-table rows (Kodama assistant only,
 * no probe row); the in-session probe card was then denied.
 *
 * Both-branch honesty: after the +25h advance the Kodama page is
 * reloaded. If the stale card is still visible, clicking deny is
 * the decide path and must return the expired toast with no agent
 * created. If the card is already gone after reload (server
 * pending list excludes it), the toast leg cannot run that run:
 * that shape is recorded in annotations, absence is asserted
 * across a further reload and in a fresh page, and the
 * after-restore persistence leg (card still absent at offset 0,
 * unlike 89 where it returns) is the discriminating proof. Silent
 * vanish alone is never claimed as toast coverage.
 *
 * @module
 */
import { expect, test, type Browser, type BrowserContext, type Page } from '@playwright/test'
import {
  advanceServerClock,
  ensureWorkspace,
  fakeControl,
  fakeState,
  userPillCount,
  waitIdle,
  waitTranscriptLoaded,
} from '../boot.ts'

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
    // hasNotText メイン: Kodama's preview line contains the display name (creation echo).
    const probeSidebarButton = sidebarNav
      .getByRole('button')
      .filter({ hasText: DISPLAY_NAME })
      .filter({ hasNotText: 'メイン' })
    // Token-scoped card: only the pending card carrying this scenario's slug counts.
    const card = page.locator('[data-slot="approval-request"]').filter({ hasText: SLUG })
    const cardHeading = card.getByRole('heading', { name: HEADING })
    const denyButton = card.getByRole('button', { name: '拒否', exact: true })
    const approveButton = card.getByRole('button', { name: '承認', exact: true })
    // Decide toasts are page-scope (settings closed at decide time;
    // WorkspacePage decide branch, cf. 58 already-decided page.getByText).
    const expiredToast = page.getByText(EXPIRED_TOAST, { exact: true })
    const settingsButton = page.getByRole('button', { name: '設定', exact: true })
    const settingsNav = page.getByRole('navigation', { name: '設定の項目' })
    // The settings dialog is identified by the settings nav it contains; hidden
    // alertdialogs may linger in the DOM, so visibility is asserted, not detachment.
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
      // 1. Baseline card at offset 0: send '[e2e:create] ProbeClock116 | probeclock116' from Kodama; poll pill delta +1 before waitIdle; waitIdle; approval card visible; capture card <time datetime> expiresAt (assert approx real now+24h in a generous window, shape only).
      await composer.fill(MESSAGE)
      await composer.press('Enter')
      // Poll the pill before waitIdle: right after send the run may not be visible
      // yet, so waitIdle alone could return on a false idle.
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
      // Offset-0 shape only: expiresAt is serverNow + 24h (generous window,
      // never an exact instant - SPEC sections 0/11 timing honesty).
      const ttlMs = expiresAtMs - Date.now()
      expect(ttlMs).toBeGreaterThan(23 * 3_600_000)
      expect(ttlMs).toBeLessThan(25 * 3_600_000)
      callsAfterBaseline = (await fakeState()).calls.length
      await expect(probeSidebarButton).toHaveCount(0)
      await expect(page.getByText('エージェントに接続できません')).toHaveCount(0)

      // 2. Advance the SERVER clock past expiry: advanceServerClock(90_000_000) (+25h) via the boot helper (test-side Node only, never a browser fetch); resolves when the agents port answers again with a fresh registry entry.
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

      // 3. Stale-card decide after reopening the Kodama conversation (page.reload + waitTranscriptLoaded): if the card is still visible, click 拒否 and poll the expired toast (server-side expiry proof) with no already-decided/destructive toast; if already gone, record the gone-branch shape in annotations and assert via a further fresh reload that the card never returns while the offset is advanced (never both-blind; silent vanish alone is not toast coverage).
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

      // 4. Fresh-page leg: open a new page (real clock, never page.clock) and goto '/'; approval card absent while the offset is still advanced (server exclusion, not the browser-side UI filter of 89). A fresh context is used because pages from browser.newPage() cannot spawn siblings via context().newPage() (89/60 precedent).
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
        .getByRole('button')
        .filter({ hasText: DISPLAY_NAME })
        .filter({ hasNotText: 'メイン' })
      await freshPage.goto('/')
      await waitTranscriptLoaded(freshPage)
      await waitIdle(freshPage)
      await expect.poll(async () => cardB.count(), { timeout: 60_000, intervals: [250] }).toBe(0)
      await expect
        .poll(async () => probeSidebarButtonB.count(), { timeout: 30_000, intervals: [250] })
        .toBe(0)

      // 5. Restore the real server clock with advanceServerClock(0); reload the fresh page and page A: card STILL absent in both (persistence proof - the inverse of 89, where removing the mocked browser clock brought the card back because the server row stayed pending).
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

      // 6. Cleanup verification: no ProbeClock116 agent row anywhere (settings poll bounded, after the expired decide has settled - an expired decide queues no resume turn, so nothing pending can still create it); close settings, reset fake control.
      await settingsButton.click()
      await expect(settingsDialog).toBeVisible()
      await settingsNav.getByRole('button', { name: 'エージェント', exact: true }).click()
      await expect(agentsRegion).toBeVisible()
      await expect(agentsTable).toBeVisible()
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
      // Restore offset 0 in finally if the +25h advance was applied and the
      // restore leg did not complete; the helper resolves only once the
      // agents port answers again with a fresh registry entry.
      try {
        if (needsRestore) {
          await advanceServerClock(0).catch(() => {})
          needsRestore = false
        }
      } catch {
        // Best-effort restore only; the original failure stays the signal.
      }
      try {
        if (pageB !== undefined) {
          await pageB.close().catch(() => {})
          pageB = undefined
        }
        if (contextB !== undefined) {
          await contextB.close().catch(() => {})
          contextB = undefined
        }
      } catch {
        // Best-effort close only.
      }
      try {
        if (await settingsDialog.isVisible().catch(() => false)) {
          await page.keyboard.press('Escape').catch(() => {})
          await expect(settingsDialog)
            .toBeHidden({ timeout: 30_000 })
            .catch(() => {})
        }
        // Nothing pending on the primary path (card expired). A still-visible
        // card here is reachable only on a failure path (e.g. it returned
        // after restore): deny it once under the restored clock so no probe
        // approval leaks, without masking the original failure.
        if (
          (await card.count().catch(() => 0)) > 0 &&
          (await denyButton.isEnabled().catch(() => false))
        ) {
          await denyButton.click()
          await expect.poll(async () => card.count(), { timeout: 30_000, intervals: [250] }).toBe(0)
          await waitIdle(page, 60_000).catch(() => {})
        }
      } catch {
        // Best-effort cleanup only.
      }
      await fakeControl({ delayMs: 0, chunkDelayMs: 0, failNext401: 0 }).catch(() => {})
    }
    // Reached only when the step assertions passed: the expired card is gone
    // in page A and no pending probe approval was left behind.
    expect(cleaned).toBe(true)
    await expect(card).toHaveCount(0)
  })
})
