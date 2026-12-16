/**
 * Multi-tab concurrent sessions (§9/§10.6): one context, two pages on the same
 * Kodama workspace. A send in page A is placed exactly once (one fake call) and
 * page B — already subscribed via its own same-origin /api/events EventSource —
 * must converge on the pill+echo exactly once WITHOUT a reload. Generator note:
 * the MCP browser tools expose a single page, so cross-tab delivery cannot be
 * observed interactively here (each page still owns an independent EventSource
 * and per-page in-memory drafts); the test therefore polls B live first and,
 * only if live delivery never arrives, reloads B to record the observed
 * exploratory outcome (convergence after reload) and marks the live-delivery
 * expectation test.fixme() at the end instead of silently passing it. Composer
 * drafts are per-page state: distinct unsent texts in A/B stay isolated when A
 * sends. Standalone under playwright.config.ts (KODAMA_E2E_SUITE=full) via e2e/boot.ts.
 *
 * @module
 */
import { expect, test, type BrowserContext, type Page } from '@playwright/test'
import {
  ensureWorkspace,
  fakeControl,
  fakeState,
  userPillCount,
  waitIdle,
  waitTranscriptLoaded,
} from '../../boot.ts'

const TOKEN_A = 'TAB52A'
const DRAFT_A = 'TAB52DRAFTA'
const DRAFT_B = 'TAB52DRAFTB'

test.describe.serial('§8 Hash routing, §9 recovery/contracts, keyboard journeys', () => {
  let context: BrowserContext
  let pageA: Page
  let pageB: Page
  const pageErrorsA: string[] = []
  const pageErrorsB: string[] = []

  test.beforeAll(async ({ browser }) => {
    test.setTimeout(600_000)
    context = await browser.newContext()
    pageA = await context.newPage()
    pageB = await context.newPage()
    pageA.on('pageerror', (error) => {
      pageErrorsA.push(String(error))
    })
    pageB.on('pageerror', (error) => {
      pageErrorsB.push(String(error))
    })
    await pageA.setViewportSize({ width: 1280, height: 800 })
    await pageB.setViewportSize({ width: 1280, height: 800 })
    await ensureWorkspace(pageA, 'sk-fake-e2e-key-0123456789')
    await waitTranscriptLoaded(pageA)
    await waitIdle(pageA)
    await pageB.goto('/')
    await waitTranscriptLoaded(pageB)
    await waitIdle(pageB)
    await fakeControl({ delayMs: 0 })
  })

  test.afterAll(async () => {
    await pageA.close().catch(() => {})
    await pageB.close().catch(() => {})
    await context.close().catch(() => {})
  })

  test('Multi-tab concurrent sessions: cross-tab delivery exactly once', async () => {
    const composerA = pageA.getByRole('textbox', { name: 'Kodamaにメッセージ', exact: true })
    const composerB = pageB.getByRole('textbox', { name: 'Kodamaにメッセージ', exact: true })
    const transcriptA = pageA.locator('[data-slot="transcript"]')
    const transcriptB = pageB.locator('[data-slot="transcript"]')
    let liveDeliveryFailed = false
    try {
      const callsBefore = (await fakeState()).calls.length

      // 1. Fresh seeded stack, one context, two pages on /. Baseline fakeState ids. In page A send token TAB52A, waitIdle in A.
      await composerA.fill(TOKEN_A)
      await composerA.press('Enter')
      // Poll placement first on BOTH pages: right after Enter the run has not started, so
      // waitIdle alone can report a false idle before placement (false-idle guard).
      await expect
        .poll(async () => userPillCount(pageA, TOKEN_A), { timeout: 30_000, intervals: [250] })
        .toBe(1)
      await expect
        .poll(async () => userPillCount(pageB, TOKEN_A), { timeout: 30_000, intervals: [250] })
        .toBe(1)
        .catch(() => {})
      await waitIdle(pageA)
      expect(await userPillCount(pageA, TOKEN_A)).toBe(1)
      const callsA = (await fakeState()).calls
        .slice(callsBefore)
        .filter((c) => c.lastUserText === TOKEN_A)
      expect(callsA).toHaveLength(1)
      expect(callsA[0]?.status).toBe('completed')
      // Running/composer invariants hold in B while A completes its turn (§10.3).
      await expect(composerB).toBeVisible()
      await waitIdle(pageB)

      // 2. Poll page B transcript (waitTranscriptLoaded already satisfied; poll for the token pill) without reloading B. B receives TAB52A pill and echo exactly once via the live subscription, no duplicates. If B only converges after reload, record as exploratory finding, not a pass for live delivery.
      const liveDelivered = await expect
        .poll(async () => userPillCount(pageB, TOKEN_A), { timeout: 30_000, intervals: [250] })
        .toBe(1)
        .then(() => true)
        .catch(() => false)
      if (liveDelivered) {
        expect(await userPillCount(pageB, TOKEN_A)).toBe(1)
        await expect(transcriptB.getByText(new RegExp('fake-answer\\[' + TOKEN_A))).toHaveCount(1)
      } else {
        // Exploratory observed outcome only: B converges after reload+poll (still exactly
        // once per page). Live delivery is NOT passed — see the fixme at the end.
        liveDeliveryFailed = true
        await pageB.reload()
        await waitTranscriptLoaded(pageB)
        await expect
          .poll(async () => userPillCount(pageB, TOKEN_A), { timeout: 60_000, intervals: [250] })
          .toBe(1)
        await waitIdle(pageB)
      }
      expect(await userPillCount(pageB, TOKEN_A)).toBe(1)
      await expect(transcriptB.getByText(new RegExp('fake-answer\\[' + TOKEN_A))).toHaveCount(1)
      expect(await userPillCount(pageA, TOKEN_A)).toBe(1)
      await expect(transcriptA.getByText(new RegExp('fake-answer\\[' + TOKEN_A))).toHaveCount(1)

      // 3. Cross-tab draft isolation: type different unsent text in each composer. Each page keeps its own composer draft; sending from A does not clear B draft.
      await composerA.fill(DRAFT_A)
      await composerB.fill(DRAFT_B)
      await expect(composerA).toHaveValue(DRAFT_A)
      await expect(composerB).toHaveValue(DRAFT_B)
      await composerA.press('Enter')
      await expect
        .poll(async () => userPillCount(pageA, DRAFT_A), { timeout: 30_000, intervals: [250] })
        .toBe(1)
      await waitIdle(pageA)
      expect(await userPillCount(pageA, DRAFT_A)).toBe(1)
      await expect(composerA).toHaveValue('')
      // B draft is unchanged by A sending (per-page draft state).
      await expect(composerB).toHaveValue(DRAFT_B)
      expect(await userPillCount(pageB, DRAFT_B)).toBe(0)
      const draftCalls = (await fakeState()).calls
        .slice(callsBefore)
        .filter((c) => c.lastUserText === DRAFT_A)
      expect(draftCalls).toHaveLength(1)
      expect(draftCalls[0]?.status).toBe('completed')
      await composerB.fill('')

      // 4. Check failure conditions: FAIL if duplicate delivery in either tab, B never converges even after reload+poll, or drafts clobber across tabs — covered above.
      expect(await userPillCount(pageA, TOKEN_A)).toBe(1)
      expect(await userPillCount(pageB, TOKEN_A)).toBe(1)
      expect(pageErrorsA).toEqual([])
      expect(pageErrorsB).toEqual([])
      if (liveDeliveryFailed) {
        test.fixme(
          true,
          'Live cross-tab delivery not observed: page B converged on TAB52A only after reload (exploratory outcome asserted above), not via its live subscription without reload. Do not count this as a pass for live delivery (§9).',
        )
        throw new Error('unreachable: fixme abort above')
      }
    } finally {
      await fakeControl({ delayMs: 0 }).catch(() => {})
      await pageA.unrouteAll({ behavior: 'wait' }).catch(() => {})
      await pageB.unrouteAll({ behavior: 'wait' }).catch(() => {})
      for (const page of [pageA, pageB]) {
        const settingsDialog = page
          .locator('dialog')
          .filter({ has: page.locator('nav[aria-label="設定の項目"]') })
        if (await settingsDialog.isVisible().catch(() => false)) {
          await page.keyboard.press('Escape').catch(() => {})
          await expect(settingsDialog)
            .toBeHidden()
            .catch(() => {})
        }
        await page.setViewportSize({ width: 1280, height: 800 }).catch(() => {})
        await page.goto('/').catch(() => {})
        await waitTranscriptLoaded(page).catch(() => {})
        await waitIdle(page).catch(() => {})
      }
    }
  })
})
