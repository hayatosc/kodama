/**
 * MEMORY ORIGIN 会話から via extraction idle-delay seam + fake-extract
 * scripting (unblocks 100/111) (Scenario 117 /
 * Appendix 121 step 1).
 *
 * Seam (supervisor-side, already landed; this spec only consumes it):
 * KODAMA_EXTRACT_IDLE_DELAY_MS dev override (env.ts resolver, DEV-gated;
 * unset/invalid/prod = 600_000 default) is set to 1000 by
 * playwright.config.ts (KODAMA_E2E_SUITE=extract-origin), so on the dedicated extract stack
 * the extraction alarm fires ~1s after idle instead of after 10 minutes.
 * Fake extraction scripting (e2e/fake-provider.ts only): when a request
 * offers read_entries and the last user text contains 'Job: extract,',
 * the fake emits read_entries{} at first call, parses decoded entry
 * lines '#<id> <role>: <text>' (+ '(more after #N)' pagination /
 * '(end of entries, through #N)'), emits memory_write{kind:'fact',
 * content:<cited entry text>, importance:0.5, sourceEntryFrom:minCited,
 * sourceEntryTo:maxCited} for entries containing an EXTRACTnnTOKEN with
 * id > afterEntry (else memory_decline 'Nothing lasting'), then
 * finish_extraction{lastEntryId:through}; text fallthrough settles.
 * Stateless per request (derived from parsed history).
 *
 * Isolation: this spec runs ONLY under playwright.config.ts with
 * KODAMA_E2E_SUITE=extract-origin (UI 5181 / agents 5194 / fake 4017,
 * idle delay 1000ms set there). Running the 1s delay in a shared stack
 * would fire extraction ~1s after every idle transition suite-wide;
 * the dedicated stack confines it (checkpoint starts at 0, single agent
 * scope, state wiped per run). The full-suite stack has the production
 * 600s idle floor, so extraction materialization could NOT be spiked
 * in-session: in-session
 * verification covered only the locators and the remember baseline
 * (ツール tab remember/task_write switches checked+disabled with 許可
 * selected; 記憶 tab tabpanel + 記憶を検索 searchbox +
 * まだ何も覚えていません empty text on the fresh stack). Materialization
 * proof happens in the supervisor's extract-config run; this test is
 * not fixme for that reason and assertions stay strict - if the row
 * never materializes that is a fixture/seam defect to report, never
 * weakened coverage.
 *
 * Token discipline: assertions are token-scoped only (filter by the
 * EXTRACT117TOKEN sentence); never global memory counts - other records
 * may exist from the extractor writing chat facts beyond the token
 * sentence, so the token row is asserted exactly once by content match.
 * After the token chat, NOTHING further is sent to Kodama (each send
 * resets the extraction idle floor; polls/reloads are reads and safe).
 * Never networkidle; the pill poll before waitIdle guards false idle.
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
} from '../boot.ts'

const TOKEN = 'EXTRACT117TOKEN'
const MESSAGE = 'Remember this fact EXTRACT117TOKEN: the deploy window is Friday'
const NO_MATCH_TEXT = '表示中の記憶に一致するものがありません'
const NOMATCH_SEARCH = 'zzz-extract117-nomatch'

test.describe.serial('7. Profile panel - memory extraction origin (idle-delay seam)', () => {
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

  test('117 MEMORY ORIGIN 会話から via extraction idle-delay seam + fake-extract scripting (unblocks 100/111)', async () => {
    test.setTimeout(900_000)
    const composer = page.getByRole('textbox', { name: 'Kodamaにメッセージ', exact: true })
    const panel = page.getByRole('complementary', { name: 'エージェントの詳細' })
    const tabs = panel.getByRole('tablist', { name: '表示する内容' })
    const toolsTab = tabs.getByRole('tab', { name: 'ツール' })
    const toolsPanel = panel.getByRole('tabpanel', { name: 'ツール' })
    const memoryTab = tabs.getByRole('tab', { name: '記憶' })
    const memoryPanel = panel.getByRole('tabpanel', { name: '記憶' })
    const searchBox = memoryPanel.getByRole('searchbox', { name: '記憶を検索' })
    const switchFor = (tool: string) => toolsPanel.getByRole('switch', { name: tool, exact: true })
    const selectFor = (tool: string) =>
      toolsPanel.getByRole('combobox', { name: tool + ' の方針', exact: true })
    const tokenRow = memoryPanel.locator('li').filter({ hasText: MESSAGE })
    const row = tokenRow.first()
    const extractStep0ToolCalls = async () => {
      const state = await fakeState().catch(() => null)
      if (state === null) return []
      return state.calls.filter(
        (call) =>
          call.lastUserText.includes('Job: extract,') &&
          call.step === 0 &&
          call.kind === 'tool' &&
          call.toolNames.includes('read_entries'),
      )
    }

    try {
      // 1. Baseline: ツール tab remember/task_write locked (checked+disabled, 許可) — verify, never toggle; fresh-stack fakeState has zero extract step-0 calls before sending.
      await expect(panel).toBeVisible()
      await toolsTab.click()
      await expect(toolsTab).toHaveAttribute('aria-selected', 'true')
      await expect(toolsPanel).toBeVisible()
      for (const tool of ['remember', 'task_write']) {
        await expect(switchFor(tool)).toBeChecked()
        await expect(switchFor(tool)).toBeDisabled()
        await expect(selectFor(tool)).toBeEnabled()
        await expect(selectFor(tool)).toHaveValue('allow')
      }
      expect(await extractStep0ToolCalls()).toHaveLength(0)

      // 2. Send ONE chat message containing the unique fact sentence with token EXTRACT117TOKEN; poll pill delta +1 before waitIdle; waitIdle. From here send NOTHING further to Kodama (each send resets the extraction idle floor; polls/reloads are safe).
      const pillsBefore = await userPillCount(page, TOKEN)
      await composer.fill(MESSAGE)
      await composer.press('Enter')
      await expect
        .poll(async () => userPillCount(page, TOKEN), { timeout: 30_000, intervals: [250] })
        .toBe(pillsBefore + 1)
      await waitIdle(page)
      expect(await userPillCount(page, TOKEN)).toBe(pillsBefore + 1)
      await expect(composer).toBeEnabled()
      await expect(page.locator('[data-slot="approval-request"]')).toHaveCount(0)

      // 3. Bounded poll ≤120s (expect.poll 500ms; one reload mid-window allowed to force operations recount): open 記憶 tab, search EXTRACT117TOKEN; assert row materializes: kind badge 事実, origin word 会話から, body contains the EXTRACT117TOKEN sentence (entry text), M/D date.
      await memoryTab.click()
      await expect(memoryTab).toHaveAttribute('aria-selected', 'true')
      await expect(memoryPanel).toBeVisible()
      await searchBox.fill(TOKEN)
      await expect(searchBox).toHaveValue(TOKEN)
      const pollStart = Date.now()
      try {
        await expect
          .poll(async () => tokenRow.count(), { timeout: 30_000, intervals: [500] })
          .toBe(1)
      } catch {
        // Tab may have cached the empty list at open; one reload forces a recount.
        await page.reload()
        await waitTranscriptLoaded(page)
        await memoryTab.click()
        await expect(memoryTab).toHaveAttribute('aria-selected', 'true')
        await searchBox.fill(TOKEN)
        await expect(searchBox).toHaveValue(TOKEN)
        const remainingMs = Math.max(120_000 - (Date.now() - pollStart), 1_000)
        await expect
          .poll(async () => tokenRow.count(), { timeout: remainingMs, intervals: [500] })
          .toBe(1)
      }
      await expect(tokenRow).toHaveCount(1)
      await expect(row).toBeVisible()
      await expect(row.getByText('事実', { exact: true })).toBeVisible()
      await expect(row).toContainText('会話から')
      await expect(row).not.toContainText('依頼から')
      await expect(row).toContainText(MESSAGE)
      await expect(row.locator('time').first()).toBeVisible()
      await expect
        .poll(async () => (await row.textContent().catch(() => '')) ?? '', {
          timeout: 30_000,
          intervals: [250],
        })
        .toMatch(/\d{1,2}\/\d{1,2}/)

      // 4. fakeState evidence secondarily: exactly one curator extract sequence present — calls whose lastUserText contains 'Job: extract,' with step0 kind 'tool' (read_entries offered/emitted); do not assert aborted/status mechanics.
      await expect
        .poll(async () => (await extractStep0ToolCalls()).length, {
          timeout: 120_000,
          intervals: [500],
        })
        .toBe(1)
      const extractCalls = ((await fakeState().catch(() => null))?.calls ?? []).filter((call) =>
        call.lastUserText.includes('Job: extract,'),
      )
      test.info().annotations.push({
        type: '117-extract-fake-state',
        description:
          'extract calls=' +
          extractCalls
            .map(
              (call) =>
                'id=' + String(call.id) + ' step=' + String(call.step) + ' kind=' + call.kind,
            )
            .join('; '),
      })
      expect(extractCalls.filter((call) => call.step === 0 && call.kind === 'tool')).toHaveLength(1)
      expect(await extractStep0ToolCalls()).toHaveLength(1)

      // 5. Read-only: no 編集/削除 controls in memory panel; search no-match text exact when filtering to zero over the now-non-empty set ('表示中の記憶に一致するものがありません').
      await expect(memoryPanel.getByRole('button', { name: /編集|削除/ })).toHaveCount(0)
      await searchBox.fill(NOMATCH_SEARCH)
      await expect(searchBox).toHaveValue(NOMATCH_SEARCH)
      await expect(memoryPanel.getByText(NO_MATCH_TEXT).first()).toBeVisible()
      await expect(memoryPanel.locator('li').filter({ hasText: TOKEN })).toHaveCount(0)
      await searchBox.fill(TOKEN)
      await expect(searchBox).toHaveValue(TOKEN)
      await expect(tokenRow).toHaveCount(1)
      await expect(row).toBeVisible()

      // 6. Reload once, re-read row (persists, SPEC §10.6).
      await page.reload()
      await waitTranscriptLoaded(page)
      await waitIdle(page)
      await memoryTab.click()
      await expect(memoryTab).toHaveAttribute('aria-selected', 'true')
      await expect(memoryPanel).toBeVisible()
      await searchBox.fill(TOKEN)
      await expect(searchBox).toHaveValue(TOKEN)
      await expect(tokenRow).toHaveCount(1)
      await expect(row).toBeVisible()
      await expect(row.getByText('事実', { exact: true })).toBeVisible()
      await expect(row).toContainText('会話から')
      await expect(row).toContainText(MESSAGE)
      await expect
        .poll(async () => (await row.textContent().catch(() => '')) ?? '', {
          timeout: 30_000,
          intervals: [250],
        })
        .toMatch(/\d{1,2}\/\d{1,2}/)
      await expect(page.getByText('エージェントに接続できません')).toHaveCount(0)
      expect(pageErrors).toEqual([])
    } finally {
      // Finally: fakeControl reset all zero; send nothing after the token chat (cleanup needs no sends).
      await fakeControl({ delayMs: 0, chunkDelayMs: 0, failNext401: 0 }).catch(() => {})
    }
  })
})
