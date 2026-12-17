import { expect, test, type Page } from '@playwright/test'
import {
  ensureWorkspace,
  fakeControl,
  fakeState,
  userPillCount,
  waitIdle,
  waitTranscriptLoaded,
} from '../../../support/boot.ts'

const TOKEN = 'STREAMABORTTOKEN'

async function assistantTokenCount(page: Page): Promise<number> {
  return page.evaluate((token) => {
    return [
      ...document.querySelectorAll('[data-slot="transcript"] [data-role="assistant"]'),
    ].filter((el) => (el.textContent ?? '').includes(token)).length
  }, TOKEN)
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

async function thinkingTokenCount(page: Page): Promise<number> {
  return page.evaluate((token) => {
    return [...document.querySelectorAll('[data-slot="transcript"] [data-role="thinking"]')].filter(
      (el) => (el.textContent ?? '').includes(token),
    ).length
  }, TOKEN)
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

async function assistantTexts(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    return [...document.querySelectorAll('[data-slot="transcript"] [data-role="assistant"]')].map(
      (el) => el.textContent ?? '',
    )
  })
}

async function thinkingTexts(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    return [...document.querySelectorAll('[data-slot="transcript"] [data-role="thinking"]')].map(
      (el) => (el.textContent ?? '').trim(),
    )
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

test.describe.serial('1. 5. Conversation - streaming abort', () => {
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

  test('STREAMING ABORT mid-stream: stop during text gap settles idle with zero committed assistant bubbles', async () => {
    test.setTimeout(600_000)
    const composer = page.getByRole('textbox', { name: 'Kodamaにメッセージ', exact: true })
    const stopButton = page.locator('button[aria-label="停止"]')
    try {
      await fakeControl({ delayMs: 0, chunkDelayMs: 8000, failNext401: 0 })
      const userBaseline = await userPillCount(page, TOKEN)
      const assistantBaseline = await assistantTokenCount(page)
      const thinkingBaseline = await thinkingTokenCount(page)
      const chunkTwoBaseline = await assistantTokenChunkTwoCount(page)
      const streamingBaseline = await streamingCount(page)
      expect(streamingBaseline).toBe(0)
      expect(assistantBaseline).toBe(0)
      expect(thinkingBaseline).toBe(0)
      expect(chunkTwoBaseline).toBe(0)
      expect(userBaseline).toBe(0)

      await composer.fill('[e2e:stream] ' + TOKEN + ' probe')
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
      await stopButton.click()

      await waitIdle(page)
      await expect
        .poll(async () => streamingCount(page), { timeout: 30_000, intervals: [250] })
        .toBe(0)
      await expect
        .poll(async () => typingDotsMarkerCount(page), { timeout: 30_000, intervals: [250] })
        .toBe(0)
      expect(await assistantTokenChunkTwoCount(page)).toBe(chunkTwoBaseline)
      expect(await userPillCount(page, TOKEN)).toBe(userBaseline + 1)
      expect(await assistantTokenCount(page), 'aborted partial must not commit').toBe(
        assistantBaseline,
      )
      test.info().annotations.push({
        type: 'd19-evidence',
        description:
          'post-abort assistants=' +
          JSON.stringify(await assistantTexts(page)) +
          ' thinking=' +
          JSON.stringify(await thinkingTexts(page)),
      })
      const tokenCalls = (await fakeState()).calls.filter((call) =>
        call.lastUserText.includes(TOKEN),
      )
      expect(tokenCalls).toHaveLength(1)
      expect(tokenCalls[0]?.kind).toBe('stream')
      expect(tokenCalls[0]?.step).toBe(0)
      await expect(page.getByText('エージェントに接続できません')).toHaveCount(0)
      expect(pageErrors).toEqual([])

      await page.reload()
      await waitTranscriptLoaded(page)
      await waitIdle(page)
      expect(await userPillCount(page, TOKEN)).toBe(userBaseline + 1)
      expect(await streamingCount(page)).toBe(0)
      expect(await typingDotsMarkerCount(page)).toBe(0)
      expect(await assistantTokenChunkTwoCount(page)).toBe(chunkTwoBaseline)
      expect(await assistantTokenCount(page), 'aborted partial must not survive reload').toBe(
        assistantBaseline,
      )
      test.info().annotations.push({
        type: 'd19-evidence-reload',
        description:
          'after-reload assistants=' +
          JSON.stringify(await assistantTexts(page)) +
          ' thinking=' +
          JSON.stringify(await thinkingTexts(page)),
      })
      await expect(page.getByText('エージェントに接続できません')).toHaveCount(0)
      expect(pageErrors).toEqual([])
    } finally {
      await fakeControl({ delayMs: 0, chunkDelayMs: 0, failNext401: 0 })
      expect((await fakeState()).chunkDelayMs).toBe(0)
    }
  })
})
