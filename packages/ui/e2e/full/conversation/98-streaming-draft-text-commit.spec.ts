/**
 * Streaming draft text chunk mid-run + completion commits exactly once
 * (scenario 98, with 97 closes round-3 91).
 *
 * Spike evidence (Appendix 104 gate, generator, agents stack chromium):
 * winning shape response.reasoning_summary_text.delta (full T1/T2/T3
 * dump in 97-streaming-draft-thinking.spec.ts header). This scenario
 * was additionally re-verified live at the canonical
 * fakeControl({delayMs:0, chunkDelayMs:3000}) with its own token:
 * MID-RUN text gap - streaming prose
 * ['fake-stream[STREAM98TOKEN] chunk-one '] via
 * [data-role="assistant"] [data-slot="prose"][data-streaming],
 * thinking trimmed '考え中 STREAM98TOKEN' dots=3, one user pill,
 * stop=true; COMPLETION - assistants trimmed
 * ['fake-stream[STREAM98TOKEN] chunk-one chunk-two'], thinking
 * dots=0, streaming=[], stop=false; after one reload -
 * streaming=0, typing-dots markers=0, assistants=1, thinking=1,
 * users=1 (all token-scoped). The caret is CSS-only, so the
 * data-streaming attribute presence is asserted, never pixels.
 * Evaluate is used only for token-scoped counts/text reads, as the
 * plan sanctions for these count assertions. Standalone under
 * playwright.config.ts (KODAMA_E2E_SUITE=full) via e2e/boot.ts.
 *
 * @module
 */
import { expect, test, type Page } from '@playwright/test'
import {
  ensureWorkspace,
  fakeControl,
  userPillCount,
  waitIdle,
  waitTranscriptLoaded,
} from '../../boot.ts'

const TOKEN = 'STREAM98TOKEN'
const THINKING_FULL = '考え中 ' + TOKEN
const ASSISTANT_FULL = 'fake-stream[' + TOKEN + '] chunk-one chunk-two'

/** Count committed thinking pills whose trimmed text is the full last line. */
async function thinkingFullCount(page: Page): Promise<number> {
  return page.evaluate((full) => {
    return [...document.querySelectorAll('[data-slot="transcript"] [data-role="thinking"]')].filter(
      (el) => (el.textContent ?? '').trim() === full,
    ).length
  }, THINKING_FULL)
}

/** Count assistant bubbles whose trimmed text is the full committed text. */
async function assistantFullCount(page: Page): Promise<number> {
  return page.evaluate((full) => {
    return [
      ...document.querySelectorAll('[data-slot="transcript"] [data-role="assistant"]'),
    ].filter((el) => (el.textContent ?? '').trim() === full).length
  }, ASSISTANT_FULL)
}

/** Count [data-streaming] elements in the transcript (draft prose only). */
async function streamingCount(page: Page): Promise<number> {
  return page.evaluate(() => {
    return document.querySelectorAll('[data-slot="transcript"] [data-streaming]').length
  })
}

/** Count typing-dots markers (thinking span[aria-hidden="true"] with 3 <i> dots). */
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

/**
 * Mid-run streaming phase for this token: chunk-one-only wins, a
 * chunk-two sighting is reported as its own sentinel so the poll
 * failure names the defect instead of timing out generically.
 */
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
      // 1. Starting state: fresh seeded full-suite stack + fixture fake-streaming-chunks (Appendix 104 spike already encoded its markers; see the module header). fakeControl({delayMs:0, chunkDelayMs:3000}); token-scoped baselines for STREAM98TOKEN (user pills, assistant bubbles, [data-streaming] count). Send '[e2e:stream] STREAM98TOKEN text probe' + Enter; poll pill delta +1 before waitIdle.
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

      // 2. MID-RUN text window: while 停止 visible, expect.poll (30s, 250ms) for a DRAFT assistant bubble: locator '[data-role=assistant] [data-slot=prose][data-streaming]' containing 'chunk-one' and NOT containing 'chunk-two'. Assert the data-streaming attribute presence, never pixels. FAILURE if chunk-two already visible mid-run (the poll sentinel names it), or no [data-streaming] bubble appears under a >=3s gap.
      await expect(stopButton).toBeVisible({ timeout: 30_000 })
      await expect
        .poll(async () => streamingPhase(page), { timeout: 30_000, intervals: [250] })
        .toBe('chunk-one-only')
      await expect(stopButton).toBeVisible()
      expect(await streamingProse.count()).toBeGreaterThanOrEqual(1)

      // 3. Completion exactly-once: waitIdle(page); assert committed counts; reload once and re-assert identical counts. Finally reset fakeControl({chunkDelayMs:0, delayMs:0, failNext401:0}) (also on failure paths).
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
