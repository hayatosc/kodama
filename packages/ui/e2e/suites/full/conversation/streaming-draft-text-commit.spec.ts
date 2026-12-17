import { expect, test, type Page } from '@playwright/test'
import {
  ensureWorkspace,
  fakeControl,
  userPillCount,
  waitIdle,
  waitTranscriptLoaded,
} from '../../../support/boot.ts'

const TOKEN = 'STREAM98TOKEN'
const THINKING_FULL = '考え中 ' + TOKEN
const ASSISTANT_FULL = 'fake-stream[' + TOKEN + '] chunk-one chunk-two'

async function thinkingFullCount(page: Page): Promise<number> {
  return page.evaluate((full) => {
    return [...document.querySelectorAll('[data-slot="transcript"] [data-role="thinking"]')].filter(
      (el) => (el.textContent ?? '').trim() === full,
    ).length
  }, THINKING_FULL)
}

async function assistantFullCount(page: Page): Promise<number> {
  return page.evaluate((full) => {
    return [
      ...document.querySelectorAll('[data-slot="transcript"] [data-role="assistant"]'),
    ].filter((el) => (el.textContent ?? '').trim() === full).length
  }, ASSISTANT_FULL)
}

async function streamingCount(page: Page): Promise<number> {
  return page.evaluate(() => {
    return document.querySelectorAll('[data-slot="transcript"] [data-streaming]').length
  })
}

async function typingDotsMarkerCount(page: Page): Promise<number> {
  return page.evaluate(() => {
    return [...document.querySelectorAll('[data-slot="transcript"] [data-role="thinking"]')].filter(
      (el) => {
        const span = el.querySelector('span[aria-hidden="true"]')
        return span !== null && span.querySelectorAll('i').length === 3
      },
    ).length
  })
}

async function streamingPhase(page: Page): Promise<string> {
  return page.evaluate((token) => {
    const texts = [
      ...document.querySelectorAll('[data-role="assistant"] [data-slot="prose"][data-streaming]'),
    ].map((el) => el.textContent ?? '')
    if (texts.some((text) => text.includes(token) && text.includes('chunk-two'))) {
      return 'chunk-two-visible-mid-run'
    }
    if (
      texts.some(
        (text) => text.includes(token) && text.includes('chunk-one') && !text.includes('chunk-two'),
      )
    ) {
      return 'chunk-one-only'
    }
    return 'waiting'
  }, TOKEN)
}

test.describe.serial('5. Conversation, transcript, markdown and tools (streaming drafts)', () => {
  let page: Page
  const pageErrors: string[] = []

  test.beforeAll(async ({ browser }) => {
    test.setTimeout(600_000)
    page = await browser.newPage()
    page.on('pageerror', (error) => {
      pageErrors.push(String(error))
    })
    await page.setViewportSize({ width: 1280, height: 800 })
    await ensureWorkspace(page, 'sk-fake-e2e-key-0123456789')
    await waitTranscriptLoaded(page)
    await waitIdle(page)
    await fakeControl({ delayMs: 0, chunkDelayMs: 0, failNext401: 0 })
  })

  test.afterAll(async () => {
    await page.close()
  })

  test('STREAMING DRAFT TEXT chunk mid-run + completion commits exactly once', async () => {
    test.setTimeout(600_000)
    const composer = page.getByRole('textbox', { name: 'Kodamaにメッセージ', exact: true })
    const stopButton = page.locator('button[aria-label="停止"]')
    const streamingProse = page.locator(
      '[data-role="assistant"] [data-slot="prose"][data-streaming]',
    )
    try {
      await fakeControl({ delayMs: 0, chunkDelayMs: 3000, failNext401: 0 })
      const userBaseline = await userPillCount(page, TOKEN)
      const thinkingBaseline = await thinkingFullCount(page)
      const assistantBaseline = await assistantFullCount(page)
      const streamingBaseline = await streamingCount(page)
      expect(streamingBaseline).toBe(0)
      await composer.fill('[e2e:stream] ' + TOKEN + ' text probe')
      await composer.press('Enter')
      await expect
        .poll(async () => (await userPillCount(page, TOKEN)) - userBaseline, {
          timeout: 60_000,
          intervals: [250],
        })
        .toBe(1)
      expect(await userPillCount(page, TOKEN)).toBe(userBaseline + 1)

      await expect(stopButton).toBeVisible({ timeout: 30_000 })
      await expect
        .poll(async () => streamingPhase(page), { timeout: 30_000, intervals: [250] })
        .toBe('chunk-one-only')
      await expect(stopButton).toBeVisible()
      expect(await streamingProse.count()).toBeGreaterThanOrEqual(1)

      await waitIdle(page)
      await expect
        .poll(async () => assistantFullCount(page), { timeout: 30_000, intervals: [250] })
        .toBe(assistantBaseline + 1)
      await expect
        .poll(async () => streamingCount(page), { timeout: 30_000, intervals: [250] })
        .toBe(0)
      await expect
        .poll(async () => typingDotsMarkerCount(page), { timeout: 30_000, intervals: [250] })
        .toBe(0)
      expect(await thinkingFullCount(page)).toBe(thinkingBaseline + 1)
      expect(await userPillCount(page, TOKEN)).toBe(userBaseline + 1)
      await expect(page.getByText('エージェントに接続できません')).toHaveCount(0)
      expect(pageErrors).toEqual([])

      await page.reload()
      await waitTranscriptLoaded(page)
      await waitIdle(page)
      await expect
        .poll(async () => assistantFullCount(page), { timeout: 30_000, intervals: [250] })
        .toBe(assistantBaseline + 1)
      expect(await streamingCount(page)).toBe(0)
      expect(await typingDotsMarkerCount(page)).toBe(0)
      expect(await thinkingFullCount(page)).toBe(thinkingBaseline + 1)
      expect(await userPillCount(page, TOKEN)).toBe(userBaseline + 1)
      await expect(page.getByText('エージェントに接続できません')).toHaveCount(0)
      expect(pageErrors).toEqual([])
    } finally {
      await fakeControl({ chunkDelayMs: 0, delayMs: 0, failNext401: 0 }).catch(() => {})
    }
  })
})
