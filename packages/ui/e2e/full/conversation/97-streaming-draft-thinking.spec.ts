/**
 * Streaming draft thinking mid-run (scenario 97, unblocks 91).
 *
 * Spike evidence (Appendix 104 gate, generator on the agents stack,
 * chromium): winning delta shape is
 * response.reasoning_summary_text.delta as implemented in
 * e2e/fake-provider.ts sseStreamChunked - NO fallback to
 * response.reasoning_text.delta was needed and that fallback was NOT
 * applied. At the canonical fakeControl({delayMs:0, chunkDelayMs:3000}):
 * SPIKE104TOKEN's first dump already showed the text gap - thinking
 * text '考え中 SPIKE104TOKEN ' with dots=3
 * (span[aria-hidden="true"] containing 3 <i>),
 * streaming prose ['fake-stream[SPIKE104TOKEN] chunk-one '],
 * stopCount=1; the next dump showed the committed state - dots=0,
 * streaming=[], assistant 'fake-stream[SPIKE104TOKEN] chunk-one chunk-two ',
 * stopCount=0. SPIKE104BTOKEN at 3000ms confirmed the same T2/T3 values.
 * MCP tool latency (seconds between the send and poll calls) skipped
 * the pure thinking gap at 3000ms, so one extended-gap probe at
 * chunkDelayMs=8000 (same shape, SPIKE104DTOKEN, polling evaluate)
 * captured all three phases cleanly: T1 (thinking gap) draft thinking
 * '考え中 SPIKE ' (first reasoning delta = partial token) dots=3,
 * streaming=[], stop=true; T2 (text gap) '考え中 SPIKE104DTOKEN '
 * dots=3, streaming=['fake-stream[SPIKE104DTOKEN] chunk-one '],
 * stop=true; T3 (after idle) '考え中 SPIKE104DTOKEN ' dots=0,
 * streaming=[], stop=false. Consequences encoded below: the mid-run
 * draft poll keys on '考え中' + the dots marker (never the full token,
 * which the first delta has not delivered yet, and never the absence
 * of an assistant bubble, since draft thinking and draft text
 * coexist at T2); committed thinking text is compared trimmed.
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

const TOKEN = 'STREAM97TOKEN'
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

/** Count assistant bubbles carrying both the token and chunk-two. */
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

/** Whether a draft thinking item ('考え中' + typing dots) is rendered mid-run. */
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
      // 1. Spike gate first (generator, once; Appendix 104): fake-streaming-chunks emits one chunked response; DOM-dumps at the thinking gap, text gap and after completion proved response.reasoning_summary_text.delta works (evidence in the module header, no reasoning_text fallback needed). Proceed only because a draft thinking item with typing dots was observed mid-run.
      // 2. Starting state: fresh seeded full-suite stack + fixture fake-streaming-chunks. fakeControl({delayMs:0, chunkDelayMs:3000}); capture token-scoped baselines by evaluate counts (user pills, thinking items, assistant bubbles containing STREAM97TOKEN); send '[e2e:stream] STREAM97TOKEN thinking probe' via the Kodama composer + Enter; poll user-pill delta +1 BEFORE waitIdle (false-idle guard).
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

      // 3. MID-RUN thinking window: while 停止 is visible (running), expect.poll (30s, 250ms) for a DRAFT thinking item in [data-slot=transcript]: a [data-role=thinking] element whose text contains '考え中' AND carries the typing-dots marker (child span[aria-hidden=true] containing 3 <i> dots, exact selector from the spike dump). Do NOT assert absence of an assistant bubble: draft blocks coexist. FAILURE if no thinking draft appears within the poll under a >=3s chunk gap.
      await expect(stopButton).toBeVisible({ timeout: 30_000 })
      await expect
        .poll(async () => draftThinkingVisible(page), { timeout: 30_000, intervals: [250] })
        .toBe(true)
      await expect(stopButton).toBeVisible()

      // 4. Completion: waitIdle(page), then assert the committed state; finally fakeControl({chunkDelayMs:0, delayMs:0, failNext401:0}).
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
