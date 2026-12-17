import { expect, test, type BrowserContext, type Page } from '@playwright/test'
import {
  ensureWorkspace,
  fakeControl,
  waitIdle,
  waitTranscriptLoaded,
} from '../../../support/boot.ts'

const FILLER =
  ' overflow filler text to make the transcript taller than the viewport for auto-follow testing.'
const SCROLL_TOLERANCE = 24

interface ScrollMetrics {
  scrollTop: number
  scrollHeight: number
  clientHeight: number
}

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
      await expect
        .poll(async () => pillCount(target, token), { timeout: 60_000, intervals: [250] })
        .toBe(1)
      await waitIdle(target)
    }

    try {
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

      context2 = await browser.newContext({ viewport: { width: 1280, height: 800 } })
      page2 = await context2.newPage()
      page2.on('pageerror', (error) => {
        page2Errors.push(String(error))
      })
      await page2.goto('/')
      await waitTranscriptLoaded(page2)
      await waitIdle(page2)
      await sendLong(page2, 'AUTOFOLLOW73E')
      await expect
        .poll(async () => pillCount(page, 'AUTOFOLLOW73E'), { timeout: 60_000, intervals: [250] })
        .toBe(1)
      await waitIdle(page)
      expect(await pillCount(page, 'AUTOFOLLOW73E')).toBe(1)
      expect(await pillCount(page2, 'AUTOFOLLOW73E')).toBe(1)
      const afterInjection = await scrollMetrics(page)
      expect(afterInjection.scrollTop).toBeLessThanOrEqual(SCROLL_TOLERANCE)
      expect(afterInjection.scrollHeight).toBeGreaterThan(heightBeforeInjection)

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
      await expect
        .poll(
          async () => {
            const m = await scrollMetrics(page)
            return m.scrollHeight - m.clientHeight - m.scrollTop
          },
          { timeout: 30_000, intervals: [250] },
        )
        .toBeLessThanOrEqual(SCROLL_TOLERANCE)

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
      for (const token of ['AUTOFOLLOW73A', 'AUTOFOLLOW73B', 'AUTOFOLLOW73C', 'AUTOFOLLOW73D']) {
        expect(await pillCount(page, token)).toBe(1)
      }
      expect(await transcript.locator('[data-role="user"]').count()).toBeGreaterThanOrEqual(6)
      expect(pageErrors).toEqual([])
      expect(page2Errors).toEqual([])
    } finally {
      if (page2 && !page2.isClosed()) await page2.close().catch(() => {})
      if (context2) await context2.close().catch(() => {})
      await fakeControl({ delayMs: 0 }).catch(() => {})
    }
  })
})
