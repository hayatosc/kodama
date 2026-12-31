import { expect, test, type Page } from '@playwright/test'
import {
  ensureWorkspace,
  fakeControl,
  fakeState,
  userPillCount,
  waitIdle,
  waitTranscriptLoaded,
} from '../../../support/boot.ts'

const TOKEN_A = 'OFF51A'
const TOKEN_C = 'OFF51C'
const isEventsStream = (url: URL): boolean => url.pathname === '/api/events'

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

  test('Offline / SSE-cut recovery: callout, backoff reconnect, no duplicates', async () => {
    const composer = page.getByRole('textbox', { name: 'Kodamaにメッセージ', exact: true })
    const transcript = page.locator('[data-slot="transcript"]')
    const conversation = page.getByRole('main', { name: 'Kodama との会話' })
    const cutCallout = conversation
      .getByRole('status')
      .filter({ hasText: '会話の更新が途切れています' })
    try {
      const callsBefore = (await fakeState()).calls.length

      await composer.fill(TOKEN_A)
      await composer.press('Enter')
      await expect
        .poll(async () => userPillCount(page, TOKEN_A), { timeout: 30_000, intervals: [250] })
        .toBe(1)
      await waitIdle(page)
      expect(await userPillCount(page, TOKEN_A)).toBe(1)
      await expect(transcript.getByText(new RegExp('fake-answer\\[' + TOKEN_A))).toHaveCount(1)
      await expect(cutCallout).toHaveCount(0)
      await page.route(isEventsStream, async (route) => {
        await route.abort()
      })
      await page.goto('/')
      await expect(cutCallout).toBeVisible({ timeout: 30_000 })
      await expect(cutCallout).toContainText('会話の更新が途切れています')
      await expect(cutCallout).toContainText('再接続を待っています。')
      await expect(page.getByText('エージェントに接続できません')).toHaveCount(0)

      await page.unrouteAll({ behavior: 'wait' })
      await expect
        .poll(async () => (await cutCallout.count().catch(() => 1)) === 0, {
          timeout: 120_000,
          intervals: [500],
        })
        .toBe(true)
      await expect
        .poll(async () => userPillCount(page, TOKEN_A), { timeout: 60_000, intervals: [250] })
        .toBe(1)
      await waitTranscriptLoaded(page)
      await waitIdle(page)
      expect(await userPillCount(page, TOKEN_A)).toBe(1)
      await expect(transcript.getByText(new RegExp('fake-answer\\[' + TOKEN_A))).toHaveCount(1)
      await expect(page.getByText('エージェントに接続できません')).toHaveCount(0)

      await composer.fill(TOKEN_C)
      await composer.press('Enter')
      await expect
        .poll(async () => userPillCount(page, TOKEN_C), { timeout: 30_000, intervals: [250] })
        .toBe(1)
      await waitIdle(page)
      expect(await userPillCount(page, TOKEN_C)).toBe(1)
      await expect(transcript.getByText(new RegExp('fake-answer\\[' + TOKEN_C))).toHaveCount(1)
      expect(await userPillCount(page, TOKEN_A)).toBe(1)
      const callsC = (await fakeState()).calls
        .slice(callsBefore)
        .filter((c) => c.lastUserText === TOKEN_C)
      expect(callsC).toHaveLength(1)
      expect(callsC[0]?.status).toBe('completed')
    } finally {
      await page.unrouteAll({ behavior: 'wait' }).catch(() => {})
      await fakeControl({ delayMs: 0 }).catch(() => {})
      await page.setViewportSize({ width: 1280, height: 800 }).catch(() => {})
      await page.goto('/').catch(() => {})
      await waitTranscriptLoaded(page).catch(() => {})
      await waitIdle(page).catch(() => {})
    }
  })

  test('Settings that failed to load come back without a click', async () => {
    test.setTimeout(120_000)
    const failed = page.getByText('設定を読み込めませんでした', { exact: true })
    await page.route(/\/catalog(\?|$)/, (route) => route.abort())
    try {
      await page.getByRole('button', { name: '設定', exact: true }).click()
      await expect(page.getByRole('dialog')).toBeVisible()
      await page.keyboard.press('Escape')
      await expect(failed).toBeVisible({ timeout: 30_000 })
    } finally {
      await page.unrouteAll({ behavior: 'wait' })
    }
    await expect(failed).toHaveCount(0, { timeout: 15_000 })
  })

  test('Coming back online reconnects without waiting out the backoff', async () => {
    test.setTimeout(120_000)
    const cutCallout = page
      .getByRole('main', { name: 'Kodama との会話' })
      .getByRole('status')
      .filter({ hasText: '会話の更新が途切れています' })
    let attempts = 0
    await page.route(isEventsStream, async (route) => {
      attempts += 1
      await route.abort()
    })
    try {
      await page.goto('/')
      await expect(cutCallout).toBeVisible({ timeout: 30_000 })
      await expect.poll(() => attempts, { timeout: 30_000 }).toBeGreaterThanOrEqual(4)
    } finally {
      await page.unrouteAll({ behavior: 'wait' })
    }
    await page.evaluate(() => window.dispatchEvent(new Event('online')))
    await expect(cutCallout).toHaveCount(0, { timeout: 4_000 })
    await waitTranscriptLoaded(page)
  })
})
