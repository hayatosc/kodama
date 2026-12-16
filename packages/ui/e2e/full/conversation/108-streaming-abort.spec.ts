/**
 * Streaming abort mid-stream: stop during the text gap should settle idle
 * with zero committed assistant bubbles (scenario 108).
 *
 * D19 FIXED (round-5 bug fix): this test originally documented divergence
 * D19 (Appendix 114) as expected-fail — Pi emits message_end for the aborted
 * partial and transcript.ts appended/rendered it regardless of stopReason,
 * so the chunk-one fragment committed like a finished answer and survived
 * reload. itemsOf now skips pi.assistant entries whose stopReason is
 * 'aborted' (live and from snapshots), so assertion (b) below is a plain
 * hard assertion. The evidence annotations are kept for traceability.
 *
 * Live probe evidence (generator, this scenario, agents stack chromium,
 * chunkDelayMs=8000): draft bubble '[data-role=assistant]
 * [data-slot=prose][data-streaming]' read 'fake-stream[STREAMABORTTOKEN]
 * chunk-one ' (trailing space) with 停止 visible; stop clicked inside the
 * gap; after waitIdle streaming=0, dots=0, users=1, chunk-two bubbles=0 -
 * but exactly one committed assistant bubble
 * 'fake-stream[STREAMABORTTOKEN] chunk-one ' plus committed thinking
 * '考え中 STREAMABORTTOKEN', persisting identically after reload. Fake
 * __state showed exactly one call (kind 'stream', step 0, status
 * 'completed', aborted false - the Appendix 112 fixture quirk: finished is
 * preset before streaming, so aborted/status are never asserted here).
 * Selectors reuse the probe-pinned 97/98 draft shapes. Standalone under
 * playwright.config.ts (KODAMA_E2E_SUITE=full) via e2e/boot.ts.
 *
 * @module
 */
import { expect, test, type Page } from '@playwright/test'
import {
  ensureWorkspace,
  fakeControl,
  fakeState,
  userPillCount,
  waitIdle,
  waitTranscriptLoaded,
} from '../../boot.ts'

const TOKEN = 'STREAMABORTTOKEN'

/** Count committed assistant bubbles carrying the token (no draft survives waitIdle). */
async function assistantTokenCount(page: Page): Promise<number> {
  return page.evaluate((token) => {
    return [
      ...document.querySelectorAll('[data-slot="transcript"] [data-role="assistant"]'),
    ].filter((el) => (el.textContent ?? '').includes(token)).length
  }, TOKEN)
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

/** Count thinking items carrying the token. */
async function thinkingTokenCount(page: Page): Promise<number> {
  return page.evaluate((token) => {
    return [...document.querySelectorAll('[data-slot="transcript"] [data-role="thinking"]')].filter(
      (el) => (el.textContent ?? '').includes(token),
    ).length
  }, TOKEN)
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

/** All assistant bubble texts in the transcript (D19 evidence only). */
async function assistantTexts(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    return [...document.querySelectorAll('[data-slot="transcript"] [data-role="assistant"]')].map(
      (el) => el.textContent ?? '',
    )
  })
}

/** All thinking item texts, trimmed, in the transcript (D19 evidence only). */
async function thinkingTexts(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    return [...document.querySelectorAll('[data-slot="transcript"] [data-role="thinking"]')].map(
      (el) => (el.textContent ?? '').trim(),
    )
  })
}

/**
 * Mid-run streaming phase for this token: chunk-one-only wins, a
 * chunk-two sighting is reported as its own sentinel so the poll
 * failure names the race instead of timing out generically (98 parity).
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
      // 1. Starting state: fresh seeded full-suite stack + EXISTING fixture fake-streaming-chunks. fakeControl({delayMs:0, chunkDelayMs:8000, failNext401:0}); capture token-scoped baselines by evaluate counts for STREAMABORTTOKEN (user pills, committed assistant bubbles, thinking items, [data-streaming] count).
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

      // 2. Send '[e2e:stream] STREAMABORTTOKEN probe' via the Kodama composer + Enter; poll user-pill delta +1 BEFORE waitIdle (false-idle guard, 97/98 parity).
      await composer.fill('[e2e:stream] ' + TOKEN + ' probe')
      await composer.press('Enter')
      await expect
        .poll(async () => (await userPillCount(page, TOKEN)) - userBaseline, {
          timeout: 60_000,
          intervals: [250],
        })
        .toBe(1)
      expect(await userPillCount(page, TOKEN)).toBe(userBaseline + 1)

      // 3. MID-RUN text-gap window: while 停止 is visible (running), expect.poll (30s timeout, 250ms intervals) for a DRAFT assistant bubble: '[data-role=assistant] [data-slot=prose][data-streaming]' containing 'chunk-one' and NOT 'chunk-two'. The moment the poll succeeds, click 停止 - do not snapshot-wait first. FAILURE if chunk-two is already present when the poll succeeds (race lost), or no draft appears under the 8s gap.
      await expect(stopButton).toBeVisible({ timeout: 30_000 })
      await expect
        .poll(async () => streamingPhase(page), { timeout: 30_000, intervals: [250] })
        .toBe('chunk-one-only')
      await stopButton.click()

      // 4. waitIdle(page). Then assert the intended post-abort state, token-scoped: (a) zero [data-streaming]; (b) ZERO committed assistant bubbles containing STREAMABORTTOKEN; (c) zero typing-dots markers; (d) no 'chunk-two' for this token; (e) user pill still exactly baseline+1. Record committed-thinking state and assistant texts into annotations (evidence only). Secondary evidence: fakeState() exactly one stream step-0 call for the token - never assert aborted/status for stream calls (Appendix 112 quirk).
      await waitIdle(page)
      await expect
        .poll(async () => streamingCount(page), { timeout: 30_000, intervals: [250] })
        .toBe(0)
      await expect
        .poll(async () => typingDotsMarkerCount(page), { timeout: 30_000, intervals: [250] })
        .toBe(0)
      expect(await assistantTokenChunkTwoCount(page)).toBe(chunkTwoBaseline)
      expect(await userPillCount(page, TOKEN)).toBe(userBaseline + 1)
      // (b) SPEC-intended zero committed bubbles (D19 fixed in itemsOf).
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

      // 5. Reload once (page.reload + waitTranscriptLoaded + waitIdle); re-assert token-scoped counts: user pill exactly 1, [data-streaming]=0, dots=0, no chunk-two (a chunk-two here means the stop landed after completion - race, not D19), committed assistant bubbles per the same intended assertion (b).
      await page.reload()
      await waitTranscriptLoaded(page)
      await waitIdle(page)
      expect(await userPillCount(page, TOKEN)).toBe(userBaseline + 1)
      expect(await streamingCount(page)).toBe(0)
      expect(await typingDotsMarkerCount(page)).toBe(0)
      expect(await assistantTokenChunkTwoCount(page)).toBe(chunkTwoBaseline)
      // (b) again after reload: the partial must not survive a snapshot rebuild.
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
      // 6. CLEANUP in finally (both paths): fakeControl({delayMs:0, chunkDelayMs:0, failNext401:0}); verify via the fakeState echo (chunkDelayMs 0).
      await fakeControl({ delayMs: 0, chunkDelayMs: 0, failNext401: 0 })
      expect((await fakeState()).chunkDelayMs).toBe(0)
    }
  })
})
