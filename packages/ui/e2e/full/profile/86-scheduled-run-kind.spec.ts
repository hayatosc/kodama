/**
 * Scheduled-run transcript kind after a 60s once reservation fires (67 Part B, §7/§5).
 *
 * Generator probe verified in-session on the seeded agents stack: both
 * schedule_task and cancel_scheduled_task start off with the policy select
 * disabled at 許可； enabling each polls to checked + select enabled at 許可
 * (autosave, no save button). '[e2e:schedule60] SCHED86TOKEN scheduled probe
 * instruction' completes its schedule_task row with 結果 JSON whose reservation
 * id field is "id" (UUID; parse only after 結果 — the collapsed summary shows a
 * truncated id), and 詳細 > 予約 shows the SCHED86TOKEN row plus 次回の実行.
 * Without sending any further Kodama message, the transcript gained the
 * centered scheduled item '予約で起動 · 11:37' at the nominal minute, the
 * scheduled reply (fake echo of scheduledDraft, embedding the task id and
 * SCHED86TOKEN) appeared exactly once with no SCHED86TOKEN user pill in the
 * scheduled transcript, the reservation row disappeared, and Kodama
 * アクティビティ gained no row versus the captured baseline (silent success).
 * All of that persisted identically after one reload. Standalone under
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

const TOKEN = 'SCHED86TOKEN'
const MESSAGE = '[e2e:schedule60] SCHED86TOKEN scheduled probe instruction'
const INSTRUCTION = 'SCHED86TOKEN scheduled probe instruction'
const SCHEDULE_TOOLS = ['schedule_task', 'cancel_scheduled_task']

test.describe.serial('B. Scheduled-run transcript kind (unblocks 67 Part B)', () => {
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
    await fakeControl({ delayMs: 0 })
  })

  test.afterAll(async () => {
    await page.close()
  })

  test('Scheduled-run kind appears after 60s once reservation fires', async () => {
    test.setTimeout(900_000)
    const composer = page.getByRole('textbox', { name: 'Kodamaにメッセージ', exact: true })
    const panel = page.getByRole('complementary', { name: 'エージェントの詳細' })
    const tabs = panel.getByRole('tablist', { name: '表示する内容' })
    const toolsTab = tabs.getByRole('tab', { name: 'ツール' })
    const detailsTab = tabs.getByRole('tab', { name: '詳細' })
    const toolsPanel = panel.getByRole('tabpanel', { name: 'ツール' })
    const transcript = page.locator('[data-slot="transcript"]')
    const activityFeed = panel.locator('[data-slot="activity-feed"]')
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
    // Timeout-path cleanup only: if the SCHED86TOKEN reservation is still open
    // and its id was parsed, cancel it through the fake-cancel fixture so no due
    // reservation is ever left behind. On the fired path the row is already gone
    // and no further Kodama message is sent.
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
      // 1. Fresh seeded full-suite stack + fixtures fake-schedule60 and fake-cancel-schedule (Appendix 95). Enable in ツール tab: schedule_task switch ON and cancel_scheduled_task switch ON (both baseline off, select disabled at 許可 - round-3 session-verified), poll checked + selects enabled (autosave, no save button, SPEC section 7). Capture baselines before sending: Kodama 詳細 > アクティビティ row texts and the 予約 section row texts (serial stacks may already carry 67's 3600s SCHED67TOKEN row - always scope assertions to SCHED86TOKEN and baseline-delta the activity list).
      await expect(panel).toBeVisible()
      await openToolsTab()
      // Record initial switch states instead of demanding baseline-off: scenario 67's
      // restore save can lag application in serial runs (its finally now force-applies,
      // but stay tolerant). cancel_scheduled_task is untouched by 67: baseline off.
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
        await expect(switchFor(tool)).toBeChecked()
        await expect(selectFor(tool)).toBeEnabled({ timeout: 30_000 })
        await expect(selectFor(tool)).toHaveValue('allow')
      }
      // Autosave: no save button in the tools panel (§7).
      await expect(toolsPanel.getByRole('button', { name: '保存' })).toHaveCount(0)
      await openDetailsTab()
      await expect(panel.getByRole('heading', { name: 'アクティビティ' })).toBeVisible()
      const activityBaseline = await activityTexts()
      const reservationBaselineText = await panelText()
      expect(reservationBaselineText.includes(TOKEN)).toBe(false)

      // 2. Send '[e2e:schedule60] SCHED86TOKEN scheduled probe instruction' from Kodama (delay_seconds exactly 60, the schema minimum - packages/agents/src/tools/scheduled-tasks.ts:43). Poll pill delta, waitIdle, expand the schedule_task tool row, parse the reservation task_id from the 結果 JSON (generator verifies the id field name from the observed row; insertReservation returns the ScheduledTask JSON, scheduling.service.ts/agent.ts:692). Open 詳細 > 予約 and poll for the SCHED86TOKEN row plus 次回の実行.
      const pillsBefore = await userPillCount(page, TOKEN)
      const echoesBefore = countInTranscript(
        await transcriptText(),
        'fake-answer[[e2e:schedule60] SCHED86TOKEN',
      )
      const resultsBefore = countInTranscript(await transcriptText(), '結果')
      await composer.fill(MESSAGE)
      await composer.press('Enter')
      // Poll pill/echo/result deltas before waitIdle (false-idle guard).
      // Policy 許可： no approval card is expected for schedule_task (§7).
      await expect
        .poll(async () => (await userPillCount(page, TOKEN)) - pillsBefore, {
          timeout: 30_000,
          intervals: [250],
        })
        .toBe(1)
      await expect
        .poll(
          async () =>
            countInTranscript(await transcriptText(), 'fake-answer[[e2e:schedule60] SCHED86TOKEN') -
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
      // Rule line (67 parity, generator-verified): '{M/D HH:mm} に1回'.
      await expect
        .poll(async () => /\d{1,2}\/\d{1,2} \d{2}:\d{2} に1回/.test(await panelText()), {
          timeout: 30_000,
          intervals: [500],
        })
        .toBe(true)
      await expect(panel.getByText('次回の実行').first()).toBeVisible()
      await expect(panel.getByText('予約はありません')).toHaveCount(0)
      await expect(panel.getByText('· 停止中')).toHaveCount(0)

      // 3. Poll up to 240s (expect.poll, 5s intervals; at least one page reload mid-window is allowed to force operations refresh, but prefer live arrival) for the scheduled transcript kind, then waitIdle.
      // No further Kodama messages during this window (polls only): a 'new'
      // session-mode scheduled run defers while the agent is busy, which would
      // distort the nominal time. Presence/format only — never the exact instant.
      await expect
        .poll(async () => /予約で起動 · \d{2}:\d{2}/.test(await transcriptText()), {
          timeout: 240_000,
          intervals: [5_000],
        })
        .toBe(true)
      await waitIdle(page)
      await expect(transcript.getByText(/予約で起動 · \d{2}:\d{2}/).first()).toBeVisible()
      // The scheduled reply is the fake echo of scheduledDraft: it embeds both
      // the parsed task id and SCHED86TOKEN, and appears exactly once.
      const scheduledAssistant = transcript
        .locator('[data-role="assistant"]')
        .filter({ hasText: TOKEN })
        .filter({ hasText: taskId })
      await expect
        .poll(async () => scheduledAssistant.count(), { timeout: 60_000, intervals: [500] })
        .toBe(1)
      await expect(scheduledAssistant.first()).toBeVisible()
      await expect(scheduledAssistant.first()).toContainText(TOKEN)
      // Scheduled entries render as the scheduled kind, not a user pill: the
      // SCHED86TOKEN user-pill delta versus the pre-send baseline stays 0 in
      // the scheduled transcript (generator-verified in-session).
      expect(await userPillCount(page, TOKEN)).toBe(pillsBefore)
      // One reload to force the operations refresh, then re-verify the fired
      // state (silent success: no new activity row, reservation row gone).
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
        .poll(async () => scheduledAssistant.count(), { timeout: 60_000, intervals: [500] })
        .toBe(1)
      expect(await userPillCount(page, TOKEN)).toBe(pillsBefore)
      await openDetailsTab()
      await expect(panel.getByRole('heading', { name: 'アクティビティ' })).toBeVisible()
      await expect
        .poll(async () => activityTexts(), { timeout: 60_000, intervals: [1_000] })
        .toEqual(activityBaseline)
      await expect
        .poll(async () => (await panelText()).includes(TOKEN), {
          timeout: 60_000,
          intervals: [500],
        })
        .toBe(false)
      await expect(page.getByText('エージェントに接続できません')).toHaveCount(0)
      expect(pageErrors).toEqual([])
    } finally {
      // 4. Cleanup in finally (both paths): if the SCHED86TOKEN reservation row is still present (timeout path), send '[e2e:cancel-schedule] <task_id>' using the id parsed earlier, poll the cancel_scheduled_task tool row completion and the reservation row's disappearance; then disable schedule_task and cancel_scheduled_task switches back to baseline (off, select disabled, polled per 67 restore technique) and fakeControl reset. Never leave a reservation with a due time beyond the session.
      try {
        await cancelReservationIfStillPresent()
      } catch {
        // Best-effort cancel only; the original failure stays the signal.
      }
      try {
        for (const tool of SCHEDULE_TOOLS) {
          await restoreSwitch(tool)
        }
      } catch {
        // Best-effort restore only; the original failure stays the signal.
      }
      await fakeControl({ delayMs: 0 }).catch(() => {})
    }
  })
})
