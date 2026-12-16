/**
 * Scheduled-failure notification after a 60s once reservation fails via
 * failNext401 (round-4 §2.1, §7/§5).
 *
 * Generator probe verified in-session on the seeded agents stack: both
 * schedule_task and cancel_scheduled_task start off with the policy select
 * disabled at 許可； enabling each polls to checked + select enabled at 許可
 * (autosave, no save button). '[e2e:schedule60] SCHED99TOKEN scheduled
 * failure probe instruction' completes its schedule_task row with 結果 JSON
 * whose reservation id field is "id" (UUID; parse only after 結果 — the
 * collapsed summary shows a truncated id), and 詳細 > 予約 shows the
 * SCHED99TOKEN row plus 次回の実行. Arming failNext401=1 about 18s before
 * the due time produced exactly ONE further provider call (kind/status
 * failed401) whose lastUserText is '[Scheduled schedule <taskId>; nominal
 * time ...] SCHED99TOKEN scheduled failure probe instruction', the live
 * titles '予約で起動 · HH:mm' + '応答できませんでした', zero
 * 'fake-answer[[Scheduled' echoes, exactly one new activity row verbatim
 * 'HH:mm 予約: Scheduled execution failed. · 失敗' (time prefix varies),
 * and the reservation left the open list. The sidebar main button read
 * 'メイン Kodama 失敗 · 応答できませんでした' (no unread segment; D16,
 * annotation only below). After one reload the activity row was identical,
 * '予約で起動 · HH:mm' persisted, the cold title downgraded to
 * 'モデルの呼び出しでエラーが発生しました' with the live title absent, and
 * the DOM transcript showed only the scheduled segment (no user pill in
 * it; the creation pill was asserted baseline+1 before firing, 86 parity).
 * The profile panel is an implicit complementary role (aside), so panel
 * locators use getByRole queries, never a [role=complementary] attribute
 * selector. Standalone under playwright.config.ts (KODAMA_E2E_SUITE=full) via e2e/boot.ts.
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

const TOKEN = 'SCHED99TOKEN'
// Instruction kept ≤40 chars: the 予約 row renders only the first 40 chars
// (profile.ts truncation), so a longer instruction is never fully present in the DOM.
const MESSAGE = '[e2e:schedule60] SCHED99TOKEN scheduled failure probe'
const INSTRUCTION = 'SCHED99TOKEN scheduled failure probe'
const SCHEDULE_TOOLS = ['schedule_task', 'cancel_scheduled_task']

test.describe
  .serial('7. Profile panel - reservations and memory (scheduled failure, memory origins)', () => {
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

  test('SCHEDULED-FAILURE notification: 60s reservation fails via failNext401, activity row lands, reservation leaves list', async () => {
    test.setTimeout(900_000)
    const composer = page.getByRole('textbox', { name: 'Kodamaにメッセージ', exact: true })
    const panel = page.getByRole('complementary', { name: 'エージェントの詳細' })
    const tabs = panel.getByRole('tablist', { name: '表示する内容' })
    const toolsTab = tabs.getByRole('tab', { name: 'ツール' })
    const detailsTab = tabs.getByRole('tab', { name: '詳細' })
    const toolsPanel = panel.getByRole('tabpanel', { name: 'ツール' })
    const transcript = page.locator('[data-slot="transcript"]')
    const activityFeed = panel.locator('[data-slot="activity-feed"]')
    const sidebarNav = page.getByRole('navigation', { name: 'エージェント' })
    const kodamaMainButton = sidebarNav.getByRole('button').filter({ hasText: 'Kodama' })
    const switchFor = (tool: string) => toolsPanel.getByRole('switch', { name: tool, exact: true })
    const selectFor = (tool: string) =>
      toolsPanel.getByRole('combobox', { name: tool + ' の方針', exact: true })
    const countInTranscript = (text: string, needle: string): number =>
      text.split(needle).length - 1
    const transcriptText = async (): Promise<string> =>
      (await transcript.textContent().catch(() => '')) ?? ''
    const panelText = async (): Promise<string> => {
      const text = (await panel.textContent().catch(() => '')) ?? ''
      return text.replace(/\s+/g, ' ').trim()
    }
    const activityTexts = async (): Promise<string[]> =>
      (await activityFeed.locator('li').allTextContents()).map((text) =>
        text.replace(/\s+/g, ' ').trim(),
      )
    // Probe-pinned failed-schedule row components: sr-only source word 予約,
    // summary 'Scheduled execution failed.', outcome word 失敗 (HH:mm prefix
    // varies, so count by containment and pin the full shape separately).
    const failedScheduleRows = (rows: string[]): string[] =>
      rows.filter(
        (row) =>
          row.includes('予約') &&
          row.includes('Scheduled execution failed.') &&
          row.includes('失敗'),
      )
    const mainButtonText = async (): Promise<string> =>
      (
        (await kodamaMainButton
          .first()
          .textContent()
          .catch(() => '')) ?? ''
      )
        .replace(/\s+/g, ' ')
        .trim()
    const openToolsTab = async (): Promise<void> => {
      await toolsTab.click()
      await expect(toolsTab).toHaveAttribute('aria-selected', 'true')
      await expect(toolsPanel).toBeVisible()
    }
    const openDetailsTab = async (): Promise<void> => {
      await detailsTab.click()
      await expect(detailsTab).toHaveAttribute('aria-selected', 'true')
      await expect(panel.getByRole('heading', { name: '予約' })).toBeVisible({
        timeout: 30_000,
      })
    }
    // Restore one tool switch to its observed baseline (off, select disabled,
    // 許可): toggle only if needed, then poll the restored state (67 technique).
    const restoreSwitch = async (tool: string): Promise<void> => {
      await openToolsTab()
      const toolSwitch = switchFor(tool)
      if (await toolSwitch.isChecked().catch(() => false)) {
        await toolSwitch.click()
      }
      await expect
        .poll(async () => toolSwitch.isChecked().catch(() => null), {
          timeout: 30_000,
          intervals: [250],
        })
        .toBe(false)
      await expect
        .poll(
          async () =>
            selectFor(tool)
              .isDisabled()
              .catch(() => null),
          {
            timeout: 30_000,
            intervals: [250],
          },
        )
        .toBe(true)
      await expect(selectFor(tool)).toHaveValue('allow')
    }
    let taskId = ''
    // Timeout-path cleanup only: if the SCHED99TOKEN reservation is still open
    // and its id was parsed, cancel it through the fake-cancel fixture so no due
    // reservation is ever left behind. On the fired path the row is already gone
    // and no further Kodama message is sent (86 helper verbatim).
    const cancelReservationIfStillPresent = async (): Promise<void> => {
      if (taskId === '') return
      await openDetailsTab()
      if (!(await panelText()).includes(TOKEN)) return
      const cancelEchoesBefore = countInTranscript(
        await transcriptText(),
        'fake-answer[[e2e:cancel-schedule]',
      )
      const cancelResultsBefore = countInTranscript(await transcriptText(), '結果')
      await composer.fill('[e2e:cancel-schedule] ' + taskId)
      await composer.press('Enter')
      // Poll echo/result deltas before waitIdle (false-idle guard).
      await expect
        .poll(
          async () =>
            countInTranscript(await transcriptText(), 'fake-answer[[e2e:cancel-schedule]') -
            cancelEchoesBefore,
          { timeout: 60_000, intervals: [250] },
        )
        .toBe(1)
      await expect
        .poll(async () => countInTranscript(await transcriptText(), '結果') - cancelResultsBefore, {
          timeout: 60_000,
          intervals: [250],
        })
        .toBeGreaterThanOrEqual(1)
      await waitIdle(page)
      const cancelRow = transcript
        .locator('details')
        .filter({ hasText: 'cancel_scheduled_task' })
        .last()
      await expect(cancelRow).toBeVisible()
      await cancelRow.locator('summary').first().click()
      await expect(cancelRow.getByText('結果', { exact: true }).first()).toBeVisible()
      await expect(cancelRow).toContainText(taskId)
      await openDetailsTab()
      await expect
        .poll(async () => (await panelText()).includes(TOKEN), {
          timeout: 60_000,
          intervals: [500],
        })
        .toBe(false)
    }

    try {
      // 1. Starting state: fresh seeded full-suite stack; EXISTING fixtures only (fake-schedule60 + fake-cancel-schedule already in fake-provider.ts, fakeControl failNext401 - no new fixture). Enable in ツール tab: schedule_task AND cancel_scheduled_task switches ON (baseline both off, select disabled at 許可; poll checked + select enabled at 'allow', autosave no 保存 button, SPEC section 7; 86 parity). Open 詳細 tab; capture activity baseline rows ([data-slot=activity-feed] li texts) and panel text (token SCHED99TOKEN absent). Keep switches ON until the occurrence settles: #prepareScheduled refuses a disabled/deny schedule_task at fire time (schedule_disabled).
      await expect(panel).toBeVisible()
      await openToolsTab()
      // Record initial switch states instead of demanding baseline-off: scenario 67's
      // restore save can lag application in serial runs (86 hardened technique).
      const initiallyChecked = new Map<string, boolean>()
      for (const tool of SCHEDULE_TOOLS) {
        await expect(switchFor(tool)).toBeEnabled({ timeout: 30_000 })
        const wasChecked = await switchFor(tool)
          .isChecked()
          .catch(() => false)
        initiallyChecked.set(tool, wasChecked)
        if (!wasChecked) {
          await expect(selectFor(tool)).toBeDisabled()
        }
        await expect(selectFor(tool)).toHaveValue('allow')
      }
      for (const tool of SCHEDULE_TOOLS) {
        if (initiallyChecked.get(tool) !== true) {
          await switchFor(tool).click()
        }
        await expect
          .poll(
            async () =>
              switchFor(tool)
                .isChecked()
                .catch(() => null),
            {
              timeout: 30_000,
              intervals: [250],
            },
          )
          .toBe(true)
        await expect
          .poll(
            async () =>
              selectFor(tool)
                .isEnabled()
                .catch(() => null),
            {
              timeout: 30_000,
              intervals: [250],
            },
          )
          .toBe(true)
        await expect(selectFor(tool)).toHaveValue('allow')
      }
      // Autosave: no save button in the tools panel (§7).
      await expect(toolsPanel.getByRole('button', { name: '保存' })).toHaveCount(0)
      await openDetailsTab()
      await expect(panel.getByRole('heading', { name: 'アクティビティ' })).toBeVisible()
      const activityBaseline = await activityTexts()
      const failedBaselineCount = failedScheduleRows(activityBaseline).length
      const reservationBaselineText = await panelText()
      expect(reservationBaselineText.includes(TOKEN)).toBe(false)
      // Badge baseline (D16): record the observed main-button name only;
      // presence/absence of any badge segment is never asserted (§7/§4).
      test.info().annotations.push({
        type: 'd16-main-button-99-before',
        description:
          'Kodama main button before firing: ' +
          JSON.stringify(await mainButtonText()) +
          ' (D16: Sidebar main slot badge state is annotation only, never encoded as intended)',
      })

      // 2. Send '[e2e:schedule60] SCHED99TOKEN scheduled failure probe instruction' from Kodama; poll pill/echo/結果 deltas before waitIdle (86 technique); waitIdle; expand the schedule_task tool row (native details, click summary) and parse the reservation "id" UUID from the 結果 JSON; open 詳細 > 予約 and poll the SCHED99TOKEN row + '次回の実行' + rule line '{M/D HH:mm} に1回'. Capture fakeState() calls baseline AFTER waitIdle (creation turn's 2 provider calls are done: tool round + text echo). No approval card for schedule_task at 許可 (SPEC section 7); user pill for SCHED99TOKEN exactly baseline+1 (creation message only; scheduled runs never add a user pill, SPEC section 5).
      const pillsBefore = await userPillCount(page, TOKEN)
      const echoesBefore = countInTranscript(
        await transcriptText(),
        'fake-answer[[e2e:schedule60] SCHED99TOKEN',
      )
      const resultsBefore = countInTranscript(await transcriptText(), '結果')
      await composer.fill(MESSAGE)
      await composer.press('Enter')
      // Poll pill/echo/result deltas before waitIdle (false-idle guard).
      await expect
        .poll(async () => (await userPillCount(page, TOKEN)) - pillsBefore, {
          timeout: 30_000,
          intervals: [250],
        })
        .toBe(1)
      await expect
        .poll(
          async () =>
            countInTranscript(await transcriptText(), 'fake-answer[[e2e:schedule60] SCHED99TOKEN') -
            echoesBefore,
          { timeout: 60_000, intervals: [250] },
        )
        .toBe(1)
      await expect
        .poll(async () => countInTranscript(await transcriptText(), '結果') - resultsBefore, {
          timeout: 60_000,
          intervals: [250],
        })
        .toBeGreaterThanOrEqual(1)
      await waitIdle(page)
      await expect(
        page.locator('[data-slot="approval-request"]').filter({ hasText: 'schedule_task' }),
      ).toHaveCount(0)
      expect(await userPillCount(page, TOKEN)).toBe(pillsBefore + 1)
      // Baseline for the arming call-log assertion, captured after waitIdle.
      const baselineCallCount = (await fakeState()).calls.length
      // Tool row completes with 結果 JSON. The row is a native <details> closed by
      // default, so 結果 is hidden until the summary is expanded; parse the id
      // only after 結果 (the collapsed summary carries a truncated id).
      const scheduleRow = transcript.locator('details').filter({ hasText: 'schedule_task' }).last()
      await expect(scheduleRow).toBeVisible()
      await scheduleRow.locator('summary').first().click()
      await expect(scheduleRow.getByText('結果', { exact: true }).first()).toBeVisible()
      await expect
        .poll(
          async () => {
            const text = ((await scheduleRow.textContent().catch(() => '')) ?? '').replace(
              /\s+/g,
              ' ',
            )
            const at = text.lastIndexOf('結果')
            if (at < 0) return ''
            const matched = text.slice(at).match(/"id"\s*:\s*"([^"]+)"/)
            taskId = matched?.[1] ?? ''
            return taskId
          },
          { timeout: 30_000, intervals: [250] },
        )
        .not.toBe('')
      expect(taskId).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i)
      await openDetailsTab()
      await expect
        .poll(async () => (await panelText()).includes(TOKEN), {
          timeout: 60_000,
          intervals: [500],
        })
        .toBe(true)
      await expect(panel.getByText(INSTRUCTION).first()).toBeVisible()
      // Rule line (67/86 parity, probe-verified): '{M/D HH:mm} に1回'.
      await expect
        .poll(async () => /\d{1,2}\/\d{1,2} \d{2}:\d{2} に1回/.test(await panelText()), {
          timeout: 30_000,
          intervals: [500],
        })
        .toBe(true)
      await expect(panel.getByText('次回の実行').first()).toBeVisible()
      await expect(panel.getByText('予約はありません')).toHaveCount(0)
      await expect(panel.getByText('· 停止中')).toHaveCount(0)

      // 3. ARMING (timing-critical): immediately after waitIdle, fakeControl({failNext401:1, delayMs:0}). From here send NOTHING to Kodama until settle is observed - no other Kodama/Memory provider call may intervene or it consumes the 401 (reloads and operations polls are not provider calls and are safe). Poll composite state with expect.poll (timeout 240s, 5s intervals; 86 parity): transcript /予約で起動 · \d{2}:\d{2}/ present AND live title '応答できませんでした' present; then waitIdle. Exactly one provider call since arming: kind/status 'failed401', lastUserText contains '[Scheduled schedule' + taskId + SCHED99TOKEN (probe-pinned verbatim shape '[Scheduled schedule <id>; nominal time ...] SCHED99TOKEN ...'). Zero new 'fake-answer[[Scheduled' echoes (401 arrives before any SSE delta).
      // Task-scoped needle: a generic 'fake-answer[[Scheduled' delta goes negative in
      // serial runs when the scheduled session replaces the owner transcript DOM and
      // scenario 86's older scheduled echo leaves the visible transcript.
      const scheduledEchoNeedle = 'fake-answer[[Scheduled schedule ' + taskId
      const scheduledEchoesBeforeArming = countInTranscript(
        await transcriptText(),
        scheduledEchoNeedle,
      )
      await fakeControl({ failNext401: 1, delayMs: 0 })
      await expect
        .poll(
          async () => {
            const text = await transcriptText()
            return /予約で起動 · \d{2}:\d{2}/.test(text) && text.includes('応答できませんでした')
          },
          { timeout: 240_000, intervals: [5_000] },
        )
        .toBe(true)
      await waitIdle(page)
      await expect(transcript.getByText(/予約で起動 · \d{2}:\d{2}/).first()).toBeVisible()
      const callsSinceArming = (await fakeState()).calls.slice(baselineCallCount)
      expect(callsSinceArming).toHaveLength(1)
      const armedCall = callsSinceArming[0]
      expect(armedCall?.kind).toBe('failed401')
      expect(armedCall?.status).toBe('failed401')
      expect(armedCall?.lastUserText).toContain('[Scheduled schedule')
      expect(armedCall?.lastUserText).toContain(taskId)
      expect(armedCall?.lastUserText).toContain(TOKEN)
      expect(
        countInTranscript(await transcriptText(), scheduledEchoNeedle) -
          scheduledEchoesBeforeArming,
      ).toBe(0)

      // 4. Notification + reservation assertions (all poll-bounded, token-scoped, baseline-delta): read Kodama 詳細 > アクティビティ rows; read the 予約 section; record the sidebar メイン Kodama button accessible name before/after into test.info().annotations (badge state is annotation-only). Exactly +1 activity row vs baseline matching '予約: Scheduled execution failed. · 失敗' (sr-only source word '予約: ', summary 'Scheduled execution failed.', outcome word '· 失敗'; NOT the cancelled/unanswered variants - 401 settles unanswered:model_error which maps to completion 'failed'). Reservation leaves the list after firing even on failure: SCHED99TOKEN absent from the 予約 section (poll until absent). BADGE: assert NOTHING about presence/absence (D16).
      await openDetailsTab()
      await expect(panel.getByRole('heading', { name: 'アクティビティ' })).toBeVisible()
      // D16+D17 fixed: the main slot renders the unread branch, and Kodama is open, so
      // the schedule-failure notification is acknowledged on the following operations
      // refresh and the badge clears. Poll the main button name through the recount.
      await expect
        .poll(async () => (await mainButtonText()).includes('未読'), {
          timeout: 60_000,
          intervals: [1_000],
        })
        .toBe(false)
      test.info().annotations.push({
        type: 'd16-main-button-99-after',
        description:
          'Kodama main button after scheduled failure settle (badge cleared read-on-open): ' +
          JSON.stringify(await mainButtonText()),
      })
      // Failed-row delta is the invariant (+1). Total rendered rows may not grow in a
      // long serial run if the feed caps its rendered list (oldest row drops out as the
      // failure row enters — observed [0, 1] in the full run), so totals are not asserted.
      await expect
        .poll(
          async () => {
            const rows = await activityTexts()
            return failedScheduleRows(rows).length - failedBaselineCount
          },
          { timeout: 60_000, intervals: [1_000] },
        )
        .toBe(1)
      const activityAfterSettle = await activityTexts()
      expect(
        failedScheduleRows(activityAfterSettle).some((row) =>
          /予約: Scheduled execution failed\. · 失敗/.test(row),
        ),
      ).toBe(true)
      await expect
        .poll(async () => (await panelText()).includes(TOKEN), {
          timeout: 60_000,
          intervals: [500],
        })
        .toBe(false)
      // No user pill was minted in the scheduled segment: the DOM transcript now
      // shows the scheduled (new-session) segment only, so the SCHED99TOKEN
      // user-pill count returns to the pre-send baseline (86 parity, probe-
      // verified). The creation pill itself was asserted baseline+1 in step 2.
      expect(await userPillCount(page, TOKEN)).toBe(pillsBefore)

      // 5. Reload once (page.reload + waitTranscriptLoaded + waitIdle): re-read transcript titles, activity rows, reservation section; re-check Kodama conversation still opens from the sidebar main slot. Activity row identical after reload; '予約で起動 · HH:mm' persists. Cold title downgrades to attempt-error 'モデルの呼び出しでエラーが発生しました' and live '応答できませんでした' is ABSENT after reload. SCHED99TOKEN user pill: no pill minted at fire time (scheduled segment carries none - count stays at the pre-send baseline, creation pill asserted in step 2). No 'エージェントに接続できません', no pageerrors.
      await page.reload()
      await waitTranscriptLoaded(page)
      await waitIdle(page)
      await expect
        .poll(async () => /予約で起動 · \d{2}:\d{2}/.test(await transcriptText()), {
          timeout: 60_000,
          intervals: [500],
        })
        .toBe(true)
      await expect
        .poll(
          async () => (await transcriptText()).includes('モデルの呼び出しでエラーが発生しました'),
          {
            timeout: 60_000,
            intervals: [500],
          },
        )
        .toBe(true)
      await expect
        .poll(async () => (await transcriptText()).includes('応答できませんでした'), {
          timeout: 60_000,
          intervals: [1_000],
        })
        .toBe(false)
      await openDetailsTab()
      await expect(panel.getByRole('heading', { name: 'アクティビティ' })).toBeVisible()
      await expect
        .poll(async () => activityTexts(), { timeout: 60_000, intervals: [1_000] })
        .toEqual(activityAfterSettle)
      await expect
        .poll(async () => (await panelText()).includes(TOKEN), {
          timeout: 60_000,
          intervals: [500],
        })
        .toBe(false)
      expect(await userPillCount(page, TOKEN)).toBe(pillsBefore)
      await kodamaMainButton.first().click()
      await expect(page.getByRole('main', { name: 'Kodama との会話' })).toBeVisible({
        timeout: 30_000,
      })
      await expect(composer).toBeEnabled()
      await expect(page.getByText('エージェントに接続できません')).toHaveCount(0)
      expect(pageErrors).toEqual([])
    } finally {
      // 6. CLEANUP in finally (mandatory, both paths): FIRST fakeControl({failNext401:0, delayMs:0}) so no cleanup send can eat a stray 401; if the SCHED99TOKEN reservation is still present (timeout path only), cancel via '[e2e:cancel-schedule] <taskId>' (86 helper: poll echo/結果 deltas, row completion, reservation disappearance); restore BOTH switches to baseline off (poll unchecked + select disabled + value 'allow', 67/86 restore technique). Never leave a due reservation, an armed 401, or a toggled switch behind. Cleanup assertions: fake control reset echoed 0 via __state, reservation token absent from 予約 section, switches polled back to baseline.
      try {
        await fakeControl({ failNext401: 0, delayMs: 0, chunkDelayMs: 0 })
      } catch {
        // Best-effort reset only; the strict __state assertion below is the signal.
      }
      try {
        await cancelReservationIfStillPresent()
      } catch {
        // Best-effort cancel only; the token-absence assertion below is the signal.
      }
      try {
        for (const tool of SCHEDULE_TOOLS) {
          await restoreSwitch(tool)
        }
      } catch {
        // Best-effort restore only; the strict switch polls below are the signal.
      }
      const resetState = await fakeState()
      expect(resetState.failNext401).toBe(0)
      expect(resetState.delayMs).toBe(0)
      expect(resetState.chunkDelayMs).toBe(0)
      await openDetailsTab()
      await expect
        .poll(async () => (await panelText()).includes(TOKEN), {
          timeout: 30_000,
          intervals: [500],
        })
        .toBe(false)
      for (const tool of SCHEDULE_TOOLS) {
        await restoreSwitch(tool)
      }
    }
  })
})
