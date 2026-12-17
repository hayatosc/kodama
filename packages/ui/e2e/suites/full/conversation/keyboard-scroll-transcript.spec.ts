import { expect, test, type Page } from '@playwright/test'
import {
  ensureWorkspace,
  fakeControl,
  userPillCount,
  waitIdle,
  waitTranscriptLoaded,
} from '../../../support/boot.ts'

const SEEDED_KEY = 'sk-fake-e2e-key-0123456789'
const FILLER =
  ' overflow filler text to make the transcript taller than the viewport for keyboard scroll testing.'
const TOKENS = ['KBSCROLL92A', 'KBSCROLL92B', 'KBSCROLL92C', 'KBSCROLL92D']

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

  test('Keyboard scroll of the conversation history region', async () => {
    test.setTimeout(600_000)
    const composer = page.getByRole('textbox', { name: 'Kodamaにメッセージ', exact: true })
    const scrollRegion = page.locator('[aria-label="会話履歴"]')
    const regionFocused = async (): Promise<boolean> =>
      scrollRegion.evaluate((el) => document.activeElement === el).catch(() => false)

    const sendLong = async (token: string): Promise<void> => {
      const pillsBefore = await userPillCount(page, token)
      await composer.fill(token + FILLER.repeat(6))
      await composer.press('Enter')
      await expect
        .poll(async () => (await userPillCount(page, token)) - pillsBefore, {
          timeout: 60_000,
          intervals: [250],
        })
        .toBe(1)
      await waitIdle(page)
    }

    try {
      for (const token of TOKENS) {
        await sendLong(token)
      }
      await expect
        .poll(
          async () => {
            const m = await scrollMetrics(page)
            return m.scrollHeight - m.clientHeight
          },
          { timeout: 30_000, intervals: [250] },
        )
        .toBeGreaterThanOrEqual(200)
      await expect(scrollRegion).toHaveAttribute('tabindex', '0')
      await scrollRegion.click()
      if (!(await regionFocused())) {
        await composer.click()
        for (let tab = 0; tab < 40 && !(await regionFocused()); tab++) {
          await page.keyboard.press('Tab')
        }
      }
      await expect
        .poll(async () => regionFocused(), { timeout: 30_000, intervals: [250] })
        .toBe(true)

      await page.keyboard.press('Home')
      await expect
        .poll(async () => (await scrollMetrics(page)).scrollTop, {
          timeout: 30_000,
          intervals: [250],
        })
        .toBeLessThanOrEqual(1)
      let previousTop = (await scrollMetrics(page)).scrollTop
      let arrowDownStep = 0
      for (let press = 0; press < 3; press++) {
        const fromTop = previousTop
        await page.keyboard.press('ArrowDown')
        await expect
          .poll(async () => (await scrollMetrics(page)).scrollTop > fromTop, {
            timeout: 30_000,
            intervals: [250],
          })
          .toBe(true)
        previousTop = (await scrollMetrics(page)).scrollTop
        expect(previousTop).toBeGreaterThan(0)
        if (press === 0) arrowDownStep = previousTop - fromTop
      }
      expect(arrowDownStep).toBeGreaterThan(0)
      const beforePageDown = previousTop
      await page.keyboard.press('PageDown')
      await expect
        .poll(async () => (await scrollMetrics(page)).scrollTop - beforePageDown > arrowDownStep, {
          timeout: 30_000,
          intervals: [250],
        })
        .toBe(true)
      previousTop = (await scrollMetrics(page)).scrollTop
      await page.keyboard.press('End')
      await expect
        .poll(
          async () => {
            const m = await scrollMetrics(page)
            return Math.abs(m.scrollTop - (m.scrollHeight - m.clientHeight))
          },
          { timeout: 30_000, intervals: [250] },
        )
        .toBeLessThanOrEqual(1)
      await expect(page.getByText('エージェントに接続できません')).toHaveCount(0)
      expect(pageErrors).toEqual([])
    } finally {
      await fakeControl({ delayMs: 0 }).catch(() => {})
    }
  })
})
