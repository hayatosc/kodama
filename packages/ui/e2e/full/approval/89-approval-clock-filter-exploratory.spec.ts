/**
 * Approval card hidden by a mocked UI clock only - explicitly NOT server-expiry
 * coverage, stated plainly: this scenario mocks the browser clock in a separate
 * page B so the UI client-side filter (pendingApprovals keeps calls with
 * expiresAt > clientNow) hides the card in B. The server is never touched: the
 * server expiry is serverNow + 24h (DEFERRED_CALL_TTL_MS) and no browser clock
 * can advance workerd time, so the server row stays pending the whole time
 * (page A, real clock, still shows the card while B is mocked). The honesty
 * proof is that the card RETURNS in B (or in a fresh real-clock context B2)
 * after the mocked clock is removed/reset - nothing expired server-side. The
 * expiry toast (a server-side expired decision) is never expected or asserted
 * here. Playwright 1.63 Clock has no uninstall() (only install, pauseAt,
 * resume, runFor, fastForward, setFixedTime, setSystemTime; resume() resumes
 * mocked timers and does not restore real time), so the return step first
 * resets the mocked system time to real now via setSystemTime + resume and
 * reloads B, falling back to a fresh real-clock context B2 when the card does
 * not return in B - the fallback is commented at the step, never silent. If
 * clock install/reload fights the app shell in B (frozen timers preventing
 * load), this scenario must be marked test.fixme with that evidence instead of
 * encoding a pass. Server-side expiry stays blocked (24h server TTL) unless a
 * future serve-stack server-clock fixture is designed. Pointer
 * (round 6): real server expiry is now covered by scenario 116
 * (e2e/clock/116-approval-server-expiry.spec.ts); this UI-filter
 * leg remains exploratory non-coverage. Generator probe
 * (in-session, page A): card heading, 期限 line with ISO <time datetime> at
 * now + 24h, and 拒否/承認 buttons verified; probe card denied in-session.
 * Standalone under playwright.config.ts (KODAMA_E2E_SUITE=full) via e2e/boot.ts.
 *
 * @module
 */
import { expect, test, type Browser, type BrowserContext, type Page } from '@playwright/test'
import {
  ensureWorkspace,
  fakeControl,
  userPillCount,
  waitIdle,
  waitTranscriptLoaded,
} from '../../boot.ts'

const SEEDED_KEY = 'sk-fake-e2e-key-0123456789'
const SLUG = 'probeclock89'
const DISPLAY_NAME = 'ProbeClock89'
const MESSAGE = '[e2e:create] ProbeClock89 | probeclock89'
const HEADING = 'create_agent の実行に承認が必要です'

test.describe.serial('A. Approval card via fake create_agent (round-1 scenario 08)', () => {
  let page: Page
  let browserRef: Browser
  const pageErrors: string[] = []

  test.beforeAll(async ({ browser }) => {
    test.setTimeout(600_000)
    browserRef = browser
    page = await browser.newPage()
    page.on('pageerror', (error) => {
      pageErrors.push(String(error))
    })
    await page.setViewportSize({ width: 1280, height: 800 })
    await ensureWorkspace(page, SEEDED_KEY)
    await waitTranscriptLoaded(page)
    await waitIdle(page)
    await fakeControl({ delayMs: 0 })
  })

  test.afterAll(async () => {
    await page.close()
  })

  test('Approval card hidden by mocked UI clock only - explicitly NOT server expiry coverage', async () => {
    test.setTimeout(600_000)
    const composer = page.getByRole('textbox', { name: 'Kodamaにメッセージ', exact: true })
    const transcript = page.locator('[data-slot="transcript"]')
    // Token-scoped card: only the pending card carrying this scenario's slug counts.
    const cardA = page.locator('[data-slot="approval-request"]').filter({ hasText: SLUG })
    const cardHeadingA = cardA.getByRole('heading', { name: HEADING })
    const denyA = cardA.getByRole('button', { name: '拒否', exact: true })
    const approveA = cardA.getByRole('button', { name: '承認', exact: true })
    const sidebarNav = page.getByRole('navigation', { name: 'エージェント' })
    const probeSidebarButton = sidebarNav.getByRole('button').filter({ hasText: DISPLAY_NAME })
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
    const cardLocator = (target: Page) =>
      target.locator('[data-slot="approval-request"]').filter({ hasText: SLUG })
    const bPageErrors: string[] = []
    let contextB: BrowserContext | undefined
    let contextB2: BrowserContext | undefined
    let bPage: Page | undefined
    let b2Page: Page | undefined
    let cleaned = false
    const pillsBefore = await userPillCount(page, SLUG)

    try {
      // 1. Page A (serial main page): send '[e2e:create] ProbeClock89 | probeclock89' from Kodama; poll pill (token-scoped, poll-before-idle) + waitIdle; approval card visible in A; capture expiresAt from card <time datetime> attribute (parse ISO; assert it is approx now+24h within a generous window - format/shape only, never exact).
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
      await expect(cardA).toBeVisible({ timeout: 30_000 })
      await expect(cardHeadingA).toBeVisible()
      await expect(cardA).toContainText('New agent: model openai/gpt-6-luna')
      await expect(cardA.locator('pre')).toContainText('"displayName": "ProbeClock89"')
      await expect(cardA.locator('pre')).toContainText('"slug": "probeclock89"')
      await expect
        .poll(
          async () => {
            const text = ((await cardA.textContent().catch(() => '')) ?? '').trim()
            return /期限 \d{1,2}\/\d{1,2} \d{2}:\d{2}/.test(text) ? text : ''
          },
          { timeout: 30_000, intervals: [250] },
        )
        .not.toBe('')
      await expect(denyA).toBeEnabled()
      await expect(approveA).toBeEnabled()
      await expect
        .poll(
          async () => {
            const value = await cardA
              .locator('time')
              .getAttribute('datetime')
              .catch(() => null)
            return value !== null && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/.test(value) ? value : ''
          },
          { timeout: 30_000, intervals: [250] },
        )
        .not.toBe('')
      const expiresAtIso = (await cardA.locator('time').getAttribute('datetime')) ?? ''
      expect(expiresAtIso).not.toBe('')
      const expiresAtMs = Date.parse(expiresAtIso)
      expect(Number.isFinite(expiresAtMs)).toBe(true)
      // Server TTL shape only: expiresAt is serverNow + 24h (generous window,
      // never an exact instant - SPEC section 0/11).
      const ttlMs = expiresAtMs - Date.now()
      expect(ttlMs).toBeGreaterThan(23 * 3_600_000)
      expect(ttlMs).toBeLessThan(25 * 3_600_000)

      // 2. Page B = await browser.newContext() page (NOT page.context().newPage() - that throws for browser.newPage() pages; learned in round 2): goto('/'), waitTranscriptLoaded, waitIdle; assert same card visible in B under real clock.
      const contextBLocal = await browserRef.newContext({
        viewport: { width: 1280, height: 800 },
      })
      contextB = contextBLocal
      const pageB = await contextBLocal.newPage()
      bPage = pageB
      pageB.on('pageerror', (error) => {
        bPageErrors.push(String(error))
      })
      const cardB = cardLocator(pageB)
      await pageB.goto('/')
      await waitTranscriptLoaded(pageB)
      await waitIdle(pageB)
      await expect
        .poll(async () => cardB.count(), { timeout: 30_000, intervals: [250] })
        .toBeGreaterThanOrEqual(1)
      await expect(cardB).toBeVisible()
      await expect(cardB.getByRole('heading', { name: HEADING })).toBeVisible()
      await expect
        .poll(
          async () =>
            (await cardB
              .locator('time')
              .getAttribute('datetime')
              .catch(() => null)) ?? '',
          { timeout: 30_000, intervals: [250] },
        )
        .toBe(expiresAtIso)
      await expect(cardA).toBeVisible()

      // 3. In B only: await bPage.clock.install({ time: new Date(expiresAt + 3600_000) }); fast-forward briefly (clock.fastForward(1000) or runFor) so effects run; reload B (goto '/'); poll bounded: card ABSENT in B (UI filter) - while asserting in the same window that card STILL VISIBLE in A (real clock, server untouched). No toast assertion for expiry (never expect the server-expiry toast).
      await pageB.clock.install({ time: new Date(expiresAtMs + 3_600_000) })
      await pageB.clock.fastForward(1_000)
      await pageB.goto('/')
      await waitTranscriptLoaded(pageB)
      await expect(cardA).toBeVisible()
      await expect.poll(async () => cardB.count(), { timeout: 60_000, intervals: [250] }).toBe(0)
      // Same window, real clock in A: the server row is still pending there.
      await expect(cardA).toBeVisible()
      await expect(cardHeadingA).toBeVisible()

      // 4. Uninstall clock in B (clock.resume() via uninstall API available in this Playwright version - verify in-session; fallback: close context B and open a fresh context page B2 with real clock and assert card returns there, noting the fallback in comments); reload B; assert card visible again - this return is the honesty proof.
      // Verified in-session (Playwright 1.63 Clock types): there is NO uninstall() - only install/pauseAt/resume/runFor/fastForward/setFixedTime/setSystemTime, and resume() resumes mocked timers without restoring real time. So first reset mocked system time to real now (setSystemTime with the test-runner Date) + resume() and reload B; if the card does not return in B, take the sanctioned fallback (fresh real-clock context B2) and say so in an annotation. Either way the return proves nothing expired server-side.
      let returnedInB = false
      try {
        await pageB.clock.setSystemTime(new Date())
        await pageB.clock.resume()
        await pageB.goto('/')
        await waitTranscriptLoaded(pageB)
        await expect
          .poll(async () => cardB.isVisible().catch(() => false), {
            timeout: 30_000,
            intervals: [250],
          })
          .toBe(true)
          .catch(() => {})
        returnedInB = await cardB.isVisible().catch(() => false)
      } catch {
        returnedInB = false
      }
      let realClockPage: Page
      if (returnedInB) {
        await expect(cardB.getByRole('heading', { name: HEADING })).toBeVisible()
        await expect
          .poll(
            async () =>
              (await cardB
                .locator('time')
                .getAttribute('datetime')
                .catch(() => null)) ?? '',
            { timeout: 30_000, intervals: [250] },
          )
          .toBe(expiresAtIso)
        realClockPage = pageB
      } else {
        test.info().annotations.push({
          type: 'clock-restore-fallback',
          description:
            'Playwright 1.63 Clock has no uninstall(); setSystemTime+resume+reload in B did not restore card visibility, fell back to a fresh real-clock context B2 (see step 4 comment)',
        })
        if (contextB !== undefined) {
          await contextB.close()
          contextB = undefined
        }
        bPage = undefined
        const contextB2Local = await browserRef.newContext({
          viewport: { width: 1280, height: 800 },
        })
        contextB2 = contextB2Local
        const pageB2 = await contextB2Local.newPage()
        b2Page = pageB2
        pageB2.on('pageerror', (error) => {
          bPageErrors.push(String(error))
        })
        const cardB2 = cardLocator(pageB2)
        await pageB2.goto('/')
        await waitTranscriptLoaded(pageB2)
        await waitIdle(pageB2)
        await expect
          .poll(async () => cardB2.count(), { timeout: 30_000, intervals: [250] })
          .toBeGreaterThanOrEqual(1)
        await expect(cardB2).toBeVisible()
        await expect(cardB2.getByRole('heading', { name: HEADING })).toBeVisible()
        await expect
          .poll(
            async () =>
              (await cardB2
                .locator('time')
                .getAttribute('datetime')
                .catch(() => null)) ?? '',
            { timeout: 30_000, intervals: [250] },
          )
          .toBe(expiresAtIso)
        realClockPage = pageB2
      }
      const realCard = cardLocator(realClockPage)
      const realDeny = realCard.getByRole('button', { name: '拒否', exact: true })

      // 5. Deny the card in B (real clock; in B2 when the step-4 fallback was used): card disappears both pages (poll), no ProbeClock89 agent in settings/sidebar (bounded negative poll), pill exactly once.
      // Baseline-delta: earlier serial files leave approval echoes behind.
      const approvalEchoesBefore =
        ((await transcript.textContent()) ?? '').split(
          'fake-answer[[Event source=approval (create_agent)]',
        ).length - 1
      await expect(realDeny).toBeEnabled()
      await realDeny.click()
      await expect.poll(async () => realCard.count(), { timeout: 30_000, intervals: [250] }).toBe(0)
      await expect.poll(async () => cardA.count(), { timeout: 30_000, intervals: [250] }).toBe(0)
      // Denied result returns to the model: exactly one approval-event resume
      // echo. Poll it before waitIdle so a not-yet-restarted run cannot
      // false-idle (58 pattern).
      await expect
        .poll(
          async () => {
            const text = (await transcript.textContent()) ?? ''
            return (
              text.split('fake-answer[[Event source=approval (create_agent)]').length -
              1 -
              approvalEchoesBefore
            )
          },
          { timeout: 60_000, intervals: [250] },
        )
        .toBe(1)
      await waitIdle(page)
      await waitIdle(realClockPage)
      await expect(composer).toBeEnabled()
      expect(await userPillCount(page, SLUG)).toBe(pillsBefore + 1)
      cleaned = true
      await settingsButton.click()
      await expect(settingsDialog).toBeVisible()
      await settingsNav.getByRole('button', { name: 'エージェント', exact: true }).click()
      await expect(agentsRegion).toBeVisible()
      await expect(agentsTable).toBeVisible()
      await expect(kodamaRow).toHaveCount(1)
      // Bounded negative poll: the denied resume turn has already settled
      // above, so no pending creation remains (58 pattern).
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
      await expect(page.getByText('エージェントに接続できません')).toHaveCount(0)
      expect(pageErrors).toEqual([])
      expect(bPageErrors).toEqual([])
    } finally {
      // Close context B in finally (always - B and the fallback B2 both), and
      // deny the pending card in finally if still present (best-effort, in A
      // under the real clock) so nothing leaks serially. The original failure
      // stays the signal.
      try {
        if (b2Page !== undefined) {
          await b2Page.close().catch(() => {})
          b2Page = undefined
        }
        if (contextB2 !== undefined) {
          await contextB2.close().catch(() => {})
          contextB2 = undefined
        }
        if (bPage !== undefined) {
          await bPage.close().catch(() => {})
          bPage = undefined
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
        if ((await cardA.count().catch(() => 0)) > 0) {
          await denyA.click()
          await expect
            .poll(async () => cardA.count(), { timeout: 30_000, intervals: [250] })
            .toBe(0)
        }
      } catch {
        // Best-effort deny only.
      }
      await fakeControl({ delayMs: 0 }).catch(() => {})
    }
    // Reached only when the step assertions passed: the real-clock deny must
    // have removed the card in both pages.
    expect(cleaned).toBe(true)
    await expect(cardA).toHaveCount(0)
  })
})
