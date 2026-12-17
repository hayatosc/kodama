import { expect, test, type Page } from '@playwright/test'
import {
  ensureWorkspace,
  fakeControl,
  userPillCount,
  waitIdle,
  waitTranscriptLoaded,
} from '../../../support/boot.ts'

const TOKEN = 'STREAM97TOKEN'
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

async function assistantTokenChunkTwoCount(page: Page): Promise<number> {
  return page.evaluate((token) => {
    return [
      ...document.querySelectorAll('[data-slot="transcript"] [data-role="assistant"]'),
    ].filter((el) => {
      const text = el.textContent ?? ''
      return text.includes(token) && text.includes('chunk-two')
    }).length
  }, TOKEN)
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

async function draftThinkingVisible(page: Page): Promise<boolean> {
  return page.evaluate(() => {
    return [...document.querySelectorAll('[data-slot="transcript"] [data-role="thinking"]')].some(
      (el) => {
        const span = el.querySelector('span[aria-hidden="true"]')
        return (
          (el.textContent ?? '').includes('考え中') &&
          span !== null &&
          span.querySelectorAll('i').length === 3
        )
      },
    )
  })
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

  test('STREAMING DRAFT THINKING mid-run (unblocks 91)', async () => {
    test.setTimeout(600_000)
    const composer = page.getByRole('textbox', { name: 'Kodamaにメッセージ', exact: true })
    const stopButton = page.locator('button[aria-label="停止"]')
    try {
      await fakeControl({ delayMs: 0, chunkDelayMs: 3000, failNext401: 0 })
      const userBaseline = await userPillCount(page, TOKEN)
      const thinkingBaseline = await thinkingFullCount(page)
      const assistantBaseline = await assistantFullCount(page)
      await composer.fill('[e2e:stream] ' + TOKEN + ' thinking probe')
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
        .poll(async () => draftThinkingVisible(page), { timeout: 30_000, intervals: [250] })
        .toBe(true)
      await expect(stopButton).toBeVisible()

      await waitIdle(page)
      await expect
        .poll(async () => thinkingFullCount(page), { timeout: 30_000, intervals: [250] })
        .toBe(thinkingBaseline + 1)
      await expect
        .poll(async () => typingDotsMarkerCount(page), { timeout: 30_000, intervals: [250] })
        .toBe(0)
      await expect
        .poll(async () => assistantTokenChunkTwoCount(page), {
          timeout: 30_000,
          intervals: [250],
        })
        .toBe(assistantBaseline + 1)
      expect(await assistantFullCount(page)).toBe(assistantBaseline + 1)
      expect(await userPillCount(page, TOKEN)).toBe(userBaseline + 1)
      await expect(page.getByText('エージェントに接続できません')).toHaveCount(0)
      expect(pageErrors).toEqual([])
    } finally {
      await fakeControl({ chunkDelayMs: 0, delayMs: 0, failNext401: 0 }).catch(() => {})
    }
  })
})
