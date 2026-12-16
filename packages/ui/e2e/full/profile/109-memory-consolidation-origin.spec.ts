/**
 * MEMORY ORIGIN 整理から via scheduled dispatch + fake-consolidated-memory
 * (unblocks 101) (§2.7).
 *
 * Spike evidence (generator session, MCP stack: agents port 5189, fake 4012,
 * UI 5176; dispatch via shell curl = test-side HTTP, never browser fetch):
 * - Preflight: GET http://127.0.0.1:5189/cdn-cgi/local/explorer/api/local/workers
 *   -> HTTP 200, result[0] name 'kodama-agents' isSelf true,
 *   triggers.crons ['17 3 * * *'].
 * - Guard at spike start: fake __state calls = [] (zero 'Job: consolidate').
 * - Seeds: '[e2e:remember] [fact] CONSOL109TOKEN alpha fact' and
 *   '[e2e:remember] [fact] CONSOL109TOKEN alpha fact duplicate' each
 *   materialized within ~1s as '事実 依頼から · 12/11 <content>' rows
 *   (pill delta +1 before waitIdle, [fact] marker stripped).
 * - Dispatch (ONE, after waitIdle): POST
 *   /cdn-cgi/local/explorer/api/local/scheduled?worker=kodama-agents
 *   {cron:'17 3 * * *', scheduled_time:<now+1ms>} -> HTTP 200
 *   {"success":true,"errors":[],"messages":[],"result":{"outcome":"ok","noRetry":false}}.
 * - Fake consolidate sequence (ids 9/10/11): step0 kind 'tool', step1 kind
 *   'tool', step2 kind 'text'; every lastUserText contains
 *   'Job: consolidate scope agent:'; toolNames include 'list_records' and
 *   'memory_supersede' (offered tools; __state does not expose the emitted
 *   tool name, so the materialized merged row below is the discriminator).
 * - Raw '- id=' snippet shape: the fake scans the JSON-escaped raw request
 *   body, where list_records lines appear backslash-n separated, e.g.
 *   '- id=<uuid> revision=1 kind=fact importance=0.5 used=0
 *   observed=<date>: CONSOL109TOKEN alpha fact\n- id=<uuid> ...'.
 * - SPIKE DEFECT (fixture parse, not app behaviour) — FIXED after generation:
 *   the implemented regex /- id=... importance=...[^\n]*: ([^\n]*)/g was
 *   greedy over the escaped raw and crossed the \n escapes, collapsing both
 *   records into ONE match -> token group size 1 -> step1 emitted
 *   memory_decline (live-verified: duplicate 依頼から row remained, NO
 *   整理から merged row). The fake now parses the DECODED list output
 *   (toolOutputsOf, then any nested '- id=' string, then an escape-aware
 *   raw match) and dedupes by id; assertions below are unchanged. This
 *   test still dispatches exactly once against its seeds.
 * Standalone under playwright.config.ts (KODAMA_E2E_SUITE=full) via e2e/boot.ts
 * (dispatchScheduled reads KODAMA_E2E_AGENTS_PORT, full-suite stack 5190).
 *
 * @module
 */
import { expect, test, type Page } from '@playwright/test'
import {
  dispatchScheduled,
  ensureWorkspace,
  fakeControl,
  fakeState,
  userPillCount,
  waitIdle,
  waitTranscriptLoaded,
} from '../../boot.ts'

const TOKEN = 'CONSOL109TOKEN'
const FIRST_CONTENT = 'CONSOL109TOKEN alpha fact'
const DUPLICATE_CONTENT = 'CONSOL109TOKEN alpha fact duplicate'
const MERGED_CONTENT = 'CONSOL109TOKEN alpha fact merged'
const CONSOLIDATE_PREFIX = 'Job: consolidate scope agent:'

test.describe.serial('2. 7. Profile panel - memory consolidation via scheduled dispatch', () => {
  let page: Page
  const pageErrors: string[] = []

  test.beforeAll(async ({ browser }) => {
    test.setTimeout(900_000)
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

  test('MEMORY ORIGIN 整理から via scheduled dispatch + fake-consolidated-memory (unblocks 101)', async () => {
    test.setTimeout(900_000)
    const composer = page.getByRole('textbox', { name: 'Kodamaにメッセージ', exact: true })
    const panel = page.getByRole('complementary', { name: 'エージェントの詳細' })
    const tabs = panel.getByRole('tablist', { name: '表示する内容' })
    const toolsTab = tabs.getByRole('tab', { name: 'ツール' })
    const toolsPanel = panel.getByRole('tabpanel', { name: 'ツール' })
    const memoryTab = tabs.getByRole('tab', { name: '記憶' })
    const memoryPanel = panel.getByRole('tabpanel', { name: '記憶' })
    const searchBox = memoryPanel.getByRole('searchbox', { name: '記憶を検索' })
    const transcript = page.locator('[data-slot="transcript"]')
    const rememberSwitch = toolsPanel.getByRole('switch', { name: 'remember', exact: true })
    const rememberSelect = toolsPanel.getByRole('combobox', {
      name: 'remember の方針',
      exact: true,
    })
    const countInTranscript = (text: string, needle: string): number =>
      text.split(needle).length - 1
    const transcriptText = async (): Promise<string> =>
      (await transcript.textContent().catch(() => '')) ?? ''
    const memoryRowTexts = async (): Promise<string[]> => {
      const rows = memoryPanel.locator('li')
      const count = await rows.count().catch(() => 0)
      const texts: string[] = []
      for (let index = 0; index < count; index += 1) {
        const text =
          (await rows
            .nth(index)
            .textContent()
            .catch(() => '')) ?? ''
        texts.push(text.replace(/\s+/g, ' ').trim())
      }
      return texts
    }
    const tokenRowTexts = async (): Promise<string[]> =>
      (await memoryRowTexts()).filter((text) => text.includes(TOKEN))
    const openMemoryTab = async (): Promise<void> => {
      await memoryTab.click()
      await expect(memoryTab).toHaveAttribute('aria-selected', 'true')
      await expect(memoryPanel).toBeVisible()
      await expect(searchBox).toBeVisible()
    }
    const waitForSeedRow = async (content: string): Promise<void> => {
      await expect
        .poll(
          async () =>
            (await tokenRowTexts()).some(
              (text) =>
                text.includes(content) && text.includes('依頼から') && text.includes('事実'),
            ),
          { timeout: 120_000, intervals: [500] },
        )
        .toBe(true)
    }
    const seedRemember = async (content: string): Promise<void> => {
      const before = await transcriptText()
      const pillsBefore = await userPillCount(page, TOKEN)
      const echoNeedle = 'fake-answer[[e2e:remember] [fact] ' + content
      await composer.fill('[e2e:remember] [fact] ' + content)
      await composer.press('Enter')
      await expect
        .poll(async () => (await userPillCount(page, TOKEN)) - pillsBefore, {
          timeout: 30_000,
          intervals: [250],
        })
        .toBe(1)
      await expect
        .poll(
          async () =>
            countInTranscript(await transcriptText(), echoNeedle) -
            countInTranscript(before, echoNeedle),
          { timeout: 60_000, intervals: [250] },
        )
        .toBe(1)
      await expect
        .poll(
          async () =>
            countInTranscript(await transcriptText(), '結果') - countInTranscript(before, '結果'),
          { timeout: 60_000, intervals: [250] },
        )
        .toBeGreaterThanOrEqual(1)
      await waitIdle(page)
      expect(await userPillCount(page, TOKEN)).toBe(pillsBefore + 1)
      await expect(page.locator('[data-slot="approval-request"]')).toHaveCount(0)
      await openMemoryTab()
      await waitForSeedRow(content)
      const row = memoryPanel.locator('li').filter({ hasText: content }).first()
      await expect(row).toBeVisible()
      await expect(row.getByText('事実', { exact: true })).toBeVisible()
      await expect(row).toContainText('依頼から')
      await expect(row).toContainText(content)
      const rowText = (await row.textContent().catch(() => '')) ?? ''
      expect(rowText.includes('[fact]')).toBe(false)
      await expect
        .poll(async () => (await row.textContent().catch(() => '')) ?? '', {
          timeout: 30_000,
          intervals: [250],
        })
        .toMatch(/\d{1,2}\/\d{1,2}/)
    }
    const assertMergedRow = async (): Promise<string> => {
      const mergedRows = memoryPanel.locator('li').filter({ hasText: MERGED_CONTENT })
      await expect(mergedRows).toHaveCount(1)
      const mergedRow = mergedRows.first()
      await expect(mergedRow).toBeVisible()
      await expect(mergedRow.getByText('事実', { exact: true })).toBeVisible()
      await expect(mergedRow).toContainText('整理から')
      await expect(mergedRow).toContainText(MERGED_CONTENT)
      await expect(memoryPanel.locator('li').filter({ hasText: DUPLICATE_CONTENT })).toHaveCount(0)
      return ((await mergedRow.textContent().catch(() => '')) ?? '').replace(/\s+/g, ' ').trim()
    }

    try {
      // 1. SPIKE GATE first (generator, once; exact spec in Appendix 112): preflight GET workers on the MCP agents port (5189), seed two records, dispatch once via the Local Explorer POST, and dump the fake __state consolidate sequence plus the raw '- id=' snippet shape into the spec header; if both dispatch routes fail, STOP and keep 109 as test.fixme (never manufacture rows via DB). Spike evidence is in the module header: preflight 200 kodama-agents, dispatch HTTP 200 outcome ok, fake sequence tool/tool/text - but the step1 parse defect documented there (greedy regex over JSON-escaped raw -> memory_decline) means the intended 整理から assertion below must fail loudly until the fake regex is fixed; it is never weakened.
      // 2. Starting state: fresh seeded full-suite stack. Baseline guard: fakeState() has ZERO calls whose lastUserText contains 'Job: consolidate' (first dispatch in this stack; serial discipline - no other scenario dispatches). Verify remember baseline in ツール tab (switch checked+disabled locked, policy 許可, 84 parity - never toggle locked tools). Seed TWO same-scope records via fake-curated remember (84 flow), sequentially, each: send -> poll pill delta +1 -> waitIdle -> poll 記憶 row: (a) '[e2e:remember] [fact] CONSOL109TOKEN alpha fact' (b) '[e2e:remember] [fact] CONSOL109TOKEN alpha fact duplicate'.
      const priorConsolidate = (await fakeState()).calls.filter((call) =>
        call.lastUserText.includes('Job: consolidate'),
      )
      expect(priorConsolidate).toHaveLength(0)
      await expect(panel).toBeVisible()
      await toolsTab.click()
      await expect(toolsTab).toHaveAttribute('aria-selected', 'true')
      await expect(toolsPanel).toBeVisible()
      await expect(rememberSwitch).toBeChecked()
      await expect(rememberSwitch).toBeDisabled()
      await expect(rememberSelect).toBeEnabled()
      await expect(rememberSelect).toHaveValue('allow')
      await seedRemember(FIRST_CONTENT)
      await seedRemember(DUPLICATE_CONTENT)

      // 3. Dispatch exactly ONCE, only after waitIdle and settled config (no Kodama/Memory chat turn in flight): dispatchScheduled('17 3 * * *', Date.now() + 1) from the Node test process; assert HTTP success outcome in the Explorer response. From here send NOTHING to Kodama until the job settles.
      await waitIdle(page)
      const dispatch = await dispatchScheduled('17 3 * * *', Date.now() + 1)
      const dispatchSuccess =
        typeof dispatch === 'object' && dispatch !== null && 'success' in dispatch
          ? dispatch.success
          : undefined
      const dispatchResult =
        typeof dispatch === 'object' && dispatch !== null && 'result' in dispatch
          ? dispatch.result
          : undefined
      const dispatchOutcome =
        typeof dispatchResult === 'object' && dispatchResult !== null && 'outcome' in dispatchResult
          ? dispatchResult.outcome
          : undefined
      expect(dispatchSuccess).toBe(true)
      expect(dispatchOutcome).toBe('ok')
      test.info().annotations.push({
        type: 'dispatch-109',
        description: JSON.stringify(dispatch),
      })

      // 4. Poll fakeState() (bounded 120s) for the consolidate call sequence: step0 call with toolNames containing 'list_records' and kind 'tool'; step1 call emitting the supersede (kind 'tool', toolNames containing 'memory_supersede'); step2 text call settling the job. All three lastUserText values contain 'Job: consolidate scope agent:'.
      // __state exposes offered toolNames/kind/step only, not the emitted tool name: step0/step1 'tool' plus offered tools pin the sequence shape, and the materialized merged row in step 5 is the discriminator that step1 emitted memory_supersede rather than memory_decline (spike: decline left the duplicate row active and no merged row).
      await expect
        .poll(
          async () => {
            const calls = (await fakeState().catch(() => null))?.calls ?? []
            const consolidateCalls = calls.filter((call) =>
              call.lastUserText.includes(CONSOLIDATE_PREFIX),
            )
            const step0 = consolidateCalls.some(
              (call) =>
                call.step === 0 && call.kind === 'tool' && call.toolNames.includes('list_records'),
            )
            const step1 = consolidateCalls.some(
              (call) =>
                call.step === 1 &&
                call.kind === 'tool' &&
                call.toolNames.includes('memory_supersede'),
            )
            const step2 = consolidateCalls.some((call) => call.step === 2 && call.kind === 'text')
            const allPrefix =
              consolidateCalls.length > 0 &&
              consolidateCalls.every((call) => call.lastUserText.includes(CONSOLIDATE_PREFIX))
            return step0 && step1 && step2 && allPrefix ? 'found' : ''
          },
          { timeout: 120_000, intervals: [500] },
        )
        .toBe('found')
      const consolidateCalls = (await fakeState()).calls.filter((call) =>
        call.lastUserText.includes(CONSOLIDATE_PREFIX),
      )
      test.info().annotations.push({
        type: 'consolidate-calls-109',
        description: consolidateCalls
          .map((call) => 'id=' + call.id + ' step=' + call.step + ' kind=' + call.kind)
          .join('; '),
      })
      await waitIdle(page)

      // 5. Poll Kodama 記憶 tab (search box 記憶を検索 = 'CONSOL109TOKEN' to scope; one reload mid-window allowed to refresh operations) up to 120s for the consolidated row, then waitIdle and assert token-scoped rows. Reload once more and re-read.
      await openMemoryTab()
      await searchBox.fill(TOKEN)
      await expect(searchBox).toHaveValue(TOKEN)
      await expect
        .poll(
          async () =>
            (await tokenRowTexts()).some(
              (text) =>
                text.includes(MERGED_CONTENT) && text.includes('整理から') && text.includes('事実'),
            ),
          { timeout: 120_000, intervals: [500] },
        )
        .toBe(true)
      const mergedTextBeforeReload = await assertMergedRow()
      test.info().annotations.push({
        type: 'merged-row-109',
        description: mergedTextBeforeReload,
      })
      await page.reload()
      await waitTranscriptLoaded(page)
      await waitIdle(page)
      await openMemoryTab()
      await searchBox.fill(TOKEN)
      await expect(searchBox).toHaveValue(TOKEN)
      const mergedTextAfterReload = await assertMergedRow()
      test.info().annotations.push({
        type: 'merged-row-after-reload-109',
        description: mergedTextAfterReload,
      })
      await expect(page.getByText('エージェントに接続できません')).toHaveCount(0)
      expect(pageErrors).toEqual([])

      // 6. CLEANUP in finally (both paths): fakeControl({delayMs:0, chunkDelayMs:0, failNext401:0}); send nothing further to Kodama/Memory. No switches were toggled (remember locked baseline verified, never touched), no reservations created, no agents created/deleted. Record in test annotations: dispatch response summary, fake consolidate call ids/steps, and the 整理から row text observed.
    } finally {
      await fakeControl({ delayMs: 0, chunkDelayMs: 0, failNext401: 0 }).catch(() => {})
    }
  })
})
