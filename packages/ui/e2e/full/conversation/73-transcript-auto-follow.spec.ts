/**
 * Transcript auto-follow (§5): with an overflowing transcript scrolled to the top in
 * page 1, a second page's send must NOT move page 1 (scrollTop stays 0 within
 * tolerance) while its pill still arrives exactly once live, without reload.
 * Scrolling page 1 to the bottom manually re-glues follow for the next injection,
 * and switching the agent away and back restarts Kodama at the latest content.
 * Scroll metrics are read/written via evaluate (the plan-sanctioned exception,
 * scrollTop/scrollHeight only) and asserted with tolerance, never pixel-exact.
 * Page 2 is created via browser.newContext() in the test because pages from
 * browser.newPage() cannot spawn siblings via context().newPage(). Standalone
 * under playwright.config.ts (KODAMA_E2E_SUITE=full) via e2e/boot.ts.
 *
 * @module
 */
import { expect, test, type BrowserContext, type Page } from '@playwright/test'
import { ensureWorkspace, fakeControl, waitIdle, waitTranscriptLoaded } from '../../boot.ts'

const FILLER =
  ' overflow filler text to make the transcript taller than the viewport for auto-follow testing.'
const SCROLL_TOLERANCE = 24

interface ScrollMetrics {
  scrollTop: number
  scrollHeight: number
  clientHeight: number
}

/** Read the 会話履歴 region's scroll metrics (plan-sanctioned evaluate, scroll reads only). */
async function scrollMetrics(page: Page): Promise<ScrollMetrics> {
  const metrics = await page.evaluate(() => {
    const el = document.querySelector('[aria-label="会話履歴"]')
    if (!el) return null
    return { scrollTop: el.scrollTop, scrollHeight: el.scrollHeight, clientHeight: el.clientHeight }
  })
  if (!metrics) throw new Error('会話履歴 scroll region not found')
  return metrics
}

test.describe.serial('§5 Conversation, transcript, markdown and tools', () => {
  let page: Page
  const pageErrors: string[] = []

  test.beforeAll(async ({ browser }) => {
    test.setTimeout(600_000)
    page = await browser.newPage()
    await page.setViewportSize({ width: 1280, height: 800 })
    page.on('pageerror', (error) => {
      pageErrors.push(String(error))
    })
    await ensureWorkspace(page, 'sk-fake-e2e-key-0123456789')
    await waitTranscriptLoaded(page)
    await waitIdle(page)
    await fakeControl({ delayMs: 0 })
  })

  test.afterAll(async () => {
    await page.close()
  })

  test('Transcript auto-follow stops on scroll-up (second-page injection)', async ({ browser }) => {
    test.setTimeout(600_000)
    const transcript = page.locator('[data-slot="transcript"]')
    const scrollRegion = page.locator('[aria-label="会話履歴"]')
    let context2: BrowserContext | undefined
    let page2: Page | undefined
    const page2Errors: string[] = []

    const pillCount = async (target: Page, token: string): Promise<number> =>
      target
        .locator('[data-slot="transcript"] [data-role="user"]')
        .filter({ hasText: token })
        .count()

    const sendLong = async (target: Page, token: string): Promise<void> => {
      const box = target.getByRole('textbox', { name: 'Kodamaにメッセージ', exact: true })
      await box.fill(token + FILLER.repeat(6))
      await box.press('Enter')
      // Poll placement first on the sending page: right after Enter the run has not
      // started, so waitIdle alone can report a false idle before placement.
      await expect
        .poll(async () => pillCount(target, token), { timeout: 60_000, intervals: [250] })
        .toBe(1)
      await waitIdle(target)
    }

    try {
      // 1. Fresh seeded stack. Generate overflow in-test: >=4 long sends with unique tokens (AUTOFOLLOW-style, waitIdle between) until 会話履歴 scrollHeight > clientHeight+margin. Scroll region to top (scrollTop=0). Page 2 (same context) sends new long token; waitIdle in page 2.
      for (const token of ['AUTOFOLLOW73A', 'AUTOFOLLOW73B', 'AUTOFOLLOW73C', 'AUTOFOLLOW73D']) {
        await sendLong(page, token)
      }
      await expect
        .poll(
          async () => {
            const m = await scrollMetrics(page)
            return m.scrollHeight > m.clientHeight + 100
          },
          { timeout: 30_000, intervals: [250] },
        )
        .toBe(true)
      await scrollRegion.evaluate((el) => {
        el.scrollTop = 0
      })
      await expect
        .poll(async () => (await scrollMetrics(page)).scrollTop, {
          timeout: 30_000,
          intervals: [250],
        })
        .toBeLessThanOrEqual(SCROLL_TOLERANCE)
      const heightBeforeInjection = (await scrollMetrics(page)).scrollHeight

      // Page 2 comes from a fresh context (browser.newPage() pages cannot spawn
      // siblings via context().newPage()); it is closed in finally below.
      context2 = await browser.newContext({ viewport: { width: 1280, height: 800 } })
      page2 = await context2.newPage()
      page2.on('pageerror', (error) => {
        page2Errors.push(String(error))
      })
      await page2.goto('/')
      await waitTranscriptLoaded(page2)
      await waitIdle(page2)
      await sendLong(page2, 'AUTOFOLLOW73E')
      // Page 1 receives the new pill exactly once live, without any reload (§9/§10.6).
      await expect
        .poll(async () => pillCount(page, 'AUTOFOLLOW73E'), { timeout: 60_000, intervals: [250] })
        .toBe(1)
      await waitIdle(page)
      expect(await pillCount(page, 'AUTOFOLLOW73E')).toBe(1)
      expect(await pillCount(page2, 'AUTOFOLLOW73E')).toBe(1)
      // Auto-follow stopped: page 1 stays at the top (tolerance, never pixel-exact)
      // even though the transcript grew underneath it (§5).
      const afterInjection = await scrollMetrics(page)
      expect(afterInjection.scrollTop).toBeLessThanOrEqual(SCROLL_TOLERANCE)
      expect(afterInjection.scrollHeight).toBeGreaterThan(heightBeforeInjection)

      // 2. Scroll page 1 to bottom manually; page 2 sends again. Then switch agent away/back (Memory agent, or probe agent if fake-create present).
      await scrollRegion.evaluate((el) => {
        el.scrollTop = el.scrollHeight
      })
      await expect
        .poll(
          async () => {
            const m = await scrollMetrics(page)
            return m.scrollHeight - m.clientHeight - m.scrollTop
          },
          { timeout: 30_000, intervals: [250] },
        )
        .toBeLessThanOrEqual(SCROLL_TOLERANCE)
      await sendLong(page2, 'AUTOFOLLOW73F')
      await expect
        .poll(async () => pillCount(page, 'AUTOFOLLOW73F'), { timeout: 60_000, intervals: [250] })
        .toBe(1)
      await waitIdle(page)
      expect(await pillCount(page, 'AUTOFOLLOW73F')).toBe(1)
      expect(await pillCount(page2, 'AUTOFOLLOW73F')).toBe(1)
      // At the bottom, page 1 stays glued: follow resumed (§5).
      await expect
        .poll(
          async () => {
            const m = await scrollMetrics(page)
            return m.scrollHeight - m.clientHeight - m.scrollTop
          },
          { timeout: 30_000, intervals: [250] },
        )
        .toBeLessThanOrEqual(SCROLL_TOLERANCE)

      // Switch away to the Memory agent row and back: Kodama restarts at latest (§5).
      await page
        .getByRole('button', { name: /Memory agent/ })
        .first()
        .click()
      await page
        .getByRole('button', { name: /Kodama/ })
        .first()
        .click()
      await waitTranscriptLoaded(page)
      await expect
        .poll(async () => pillCount(page, 'AUTOFOLLOW73F'), { timeout: 60_000, intervals: [250] })
        .toBe(1)
      await waitIdle(page)
      await expect
        .poll(
          async () => {
            const m = await scrollMetrics(page)
            return m.scrollHeight - m.clientHeight - m.scrollTop
          },
          { timeout: 30_000, intervals: [250] },
        )
        .toBeLessThanOrEqual(SCROLL_TOLERANCE)
      // Transcript-wide exactly-once invariants (§10.4/§10.6): no token duplicated.
      for (const token of ['AUTOFOLLOW73A', 'AUTOFOLLOW73B', 'AUTOFOLLOW73C', 'AUTOFOLLOW73D']) {
        expect(await pillCount(page, token)).toBe(1)
      }
      expect(await transcript.locator('[data-role="user"]').count()).toBeGreaterThanOrEqual(6)
      expect(pageErrors).toEqual([])
      expect(page2Errors).toEqual([])

      // 3. FAILURE if page 1 jumps after injection, live pill never arrives, or switch-back not at latest — covered by the assertions above.
    } finally {
      if (page2 && !page2.isClosed()) await page2.close().catch(() => {})
      if (context2) await context2.close().catch(() => {})
      await fakeControl({ delayMs: 0 }).catch(() => {})
    }
  })
})
