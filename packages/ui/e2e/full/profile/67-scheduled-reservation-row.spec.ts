/**
 * Scheduled reservation row via fake schedule_task (§7/§5).
 *
 * Generator probe verified: schedule_task is off by default (switch
 * unchecked, policy select disabled at 許可 preselected); toggling it on
 * polls to checked + select enabled at 許可 (autosave, no save button), and
 * the send path settles the autosave before admission. '[e2e:schedule]
 * SCHED67TOKEN daily probe instruction' then completes its tool row with
 * 結果 JSON (no approval card, policy 許可）, and 詳細 > 予約 shows the row
 * 'SCHED67TOKEN daily probe instruction' + rule 'M/D HH:mm に1回' (observed
 * rendering is two lines, not one '·'-joined line) plus a '次回の実行' row,
 * with '予約はありません' gone and no '· 停止中'.
 *
 * Cleanup pollution (recorded, plan-allowed): there is no fake-cancel
 * fixture ([e2e:cancel] is absent from fake-provider.ts) and clicking the
 * reservation row exposes no cancel control in the UI (generator probe), so
 * the created once-reservation cannot be cancelled from the browser. The
 * finally block disables the schedule_task switch back to its observed
 * baseline (off, select disabled; polled) and the row text is recorded as
 * an annotation — the reservation itself remains until it fires or the
 * stack state is wiped. Part B (scheduled-run transcript kind) is the
 * separate test.fixme() below: blocked-timing (alarm min-delay), never a
 * sleep-pass. Standalone under playwright.config.ts (KODAMA_E2E_SUITE=full) via
 * e2e/boot.ts.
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

const SEEDED_KEY = 'sk-fake-e2e-key-0123456789'
const TOKEN = 'SCHED67TOKEN'
const MESSAGE = '[e2e:schedule] SCHED67TOKEN daily probe instruction'
const INSTRUCTION = 'SCHED67TOKEN daily probe instruction'

test.describe.serial('B. Memory and scheduled reservations', () => {
  let page: Page
  const pageErrors: string[] = []

  test.beforeAll(async ({ browser }) => {
    test.setTimeout(600_000)
    page = await browser.newPage()
    page.on('pageerror', (error) => {
      pageErrors.push(String(error))
    })
    await page.setViewportSize({ width: 1280, height: 800 })
    await ensureWorkspace(page, SEEDED_KEY)
    await waitTranscriptLoaded(page)
    await waitIdle(page)
    await fakeControl({ delayMs: 0 })
  })

  test.afterAll(async () => {
    await page.close()
  })

  test('Scheduled reservation row via fake schedule_task (scheduled-run kind blocked)', async () => {
    test.setTimeout(600_000)
    const composer = page.getByRole('textbox', { name: 'Kodamaにメッセージ', exact: true })
    const panel = page.getByRole('complementary', { name: 'エージェントの詳細' })
    const tabs = panel.getByRole('tablist', { name: '表示する内容' })
    const toolsTab = tabs.getByRole('tab', { name: 'ツール' })
    const detailsTab = tabs.getByRole('tab', { name: '詳細' })
    const toolsPanel = panel.getByRole('tabpanel', { name: 'ツール' })
    const scheduleSwitch = toolsPanel.getByRole('switch', {
      name: 'schedule_task',
      exact: true,
    })
    const scheduleSelect = toolsPanel.getByRole('combobox', {
      name: 'schedule_task の方針',
      exact: true,
    })
    const transcript = page.locator('[data-slot="transcript"]')
    const scheduleCard = page
      .locator('[data-slot="approval-request"]')
      .filter({ hasText: 'schedule_task' })
    // Observed baseline (generator probe): switch off, select disabled, 許可.
    const baselineChecked = false
    const baselineSelectDisabled = true
    let reservationRowText = ''

    const countInTranscript = (text: string, needle: string): number =>
      text.split(needle).length - 1
    const transcriptText = async (): Promise<string> =>
      (await transcript.textContent().catch(() => '')) ?? ''
    const openToolsTab = async (): Promise<void> => {
      await toolsTab.click()
      await expect(toolsTab).toHaveAttribute('aria-selected', 'true')
      await expect(toolsPanel).toBeVisible()
    }
    // Restore schedule_task to its observed baseline (off): toggle only if
    // needed, then poll the restored switch + select-disabled state.
    const restoreScheduleSwitch = async (): Promise<void> => {
      await openToolsTab()
      const checked = await scheduleSwitch.isChecked().catch(() => baselineChecked)
      if (checked !== baselineChecked) {
        await scheduleSwitch.click()
      }
      await expect
        .poll(async () => scheduleSwitch.isChecked().catch(() => null), {
          timeout: 30_000,
          intervals: [250],
        })
        .toBe(baselineChecked)
      await expect
        .poll(async () => scheduleSelect.isDisabled().catch(() => null), {
          timeout: 30_000,
          intervals: [250],
        })
        .toBe(baselineSelectDisabled)
      // Force the restored desired state through idle application: the polls above
      // only prove the local draft; without a following idle turn the debounced save
      // can be dropped on page close (observed: scenario 86 later saw the switch
      // still applied-on). Send one token, wait for its turn, re-poll the switch.
      const restoreToken = 'SCHED67RESTORE'
      const restorePillsBefore = await userPillCount(page, restoreToken)
      await composer.fill(restoreToken)
      await composer.press('Enter')
      await expect
        .poll(async () => (await userPillCount(page, restoreToken)) - restorePillsBefore, {
          timeout: 60_000,
          intervals: [250],
        })
        .toBe(1)
      await waitIdle(page)
      await expect(scheduleSwitch).toBeChecked({ checked: baselineChecked })
    }

    try {
      // 1. Fresh seeded stack + fake-schedule ([e2e:schedule] -> schedule_task{instruction, schedule once delay_seconds 3600}). Enable first: ツール tab schedule_task switch ON (probe baseline: unchecked, select disabled, 許可 preselected), poll select enabled (autosave, no save button, section 7).
      await expect(panel).toBeVisible()
      await openToolsTab()
      await expect(scheduleSwitch).toBeEnabled()
      await expect(scheduleSwitch).toBeChecked({ checked: baselineChecked })
      await expect(scheduleSelect).toBeDisabled()
      await expect(scheduleSelect).toHaveValue('allow')
      await scheduleSwitch.click()
      await expect(scheduleSwitch).toBeChecked()
      await expect(scheduleSelect).toBeEnabled({ timeout: 30_000 })
      await expect(scheduleSelect).toHaveValue('allow')
      // Autosave: no save button in the tools panel (§7).
      await expect(toolsPanel.getByRole('button', { name: '保存' })).toHaveCount(0)

      // 2. Send '[e2e:schedule] SCHED67TOKEN daily probe instruction' (leading text so first-40-chars predictable), waitIdle, open 詳細 > 予約. Cleanup via fake-cancel if implemented, else disable switch + record pollution.
      const tokenPillsBefore = await userPillCount(page, TOKEN)
      const resultWordsBefore = countInTranscript(await transcriptText(), '結果')
      const scheduleEchoesBefore = countInTranscript(
        await transcriptText(),
        'fake-answer[[e2e:schedule] SCHED67TOKEN',
      )
      await composer.fill(MESSAGE)
      await composer.press('Enter')
      // Poll pill/echo/result deltas before waitIdle (false-idle guard).
      // Policy 許可： no approval card is expected for schedule_task (§7).
      await expect
        .poll(async () => (await userPillCount(page, TOKEN)) - tokenPillsBefore, {
          timeout: 30_000,
          intervals: [250],
        })
        .toBe(1)
      await expect
        .poll(
          async () =>
            countInTranscript(await transcriptText(), 'fake-answer[[e2e:schedule] SCHED67TOKEN') -
            scheduleEchoesBefore,
          { timeout: 60_000, intervals: [250] },
        )
        .toBe(1)
      await expect
        .poll(async () => countInTranscript(await transcriptText(), '結果') - resultWordsBefore, {
          timeout: 60_000,
          intervals: [250],
        })
        .toBeGreaterThanOrEqual(1)
      await waitIdle(page)
      await expect(scheduleCard).toHaveCount(0)
      expect(await userPillCount(page, TOKEN)).toBe(tokenPillsBefore + 1)
      // Tool row completes with 結果 JSON. The row is a native <details> closed by
      // default, so 結果 is hidden until the summary is expanded (asserting visibility
      // on the collapsed row fails even though the text is in the DOM).
      const scheduleRow = transcript.locator('details').filter({ hasText: 'schedule_task' }).last()
      await expect(scheduleRow).toBeVisible()
      await scheduleRow.locator('summary').first().click()
      await expect(scheduleRow.getByText('結果').first()).toBeVisible()
      await expect(scheduleRow.getByText('schedule_task').first()).toBeVisible()
      // 詳細 > 予約： empty state gone, reservation row present.
      await detailsTab.click()
      await expect(detailsTab).toHaveAttribute('aria-selected', 'true')
      await expect(panel.getByRole('heading', { name: '予約' })).toBeVisible()
      await expect
        .poll(
          async () => {
            const text = ((await panel.textContent().catch(() => '')) ?? '').trim()
            return text.includes(TOKEN) ? text : ''
          },
          { timeout: 60_000, intervals: [250] },
        )
        .not.toBe('')
      await expect(panel.getByText('予約はありません')).toHaveCount(0)
      await expect(panel.getByText(INSTRUCTION).first()).toBeVisible()
      // Rule line (observed): '{M/D HH:mm} に1回' for the once/3600s schedule.
      await expect
        .poll(
          async () => {
            const text = ((await panel.textContent().catch(() => '')) ?? '').trim()
            return /\d{1,2}\/\d{1,2} \d{2}:\d{2} に1回/.test(text) ? text : ''
          },
          { timeout: 30_000, intervals: [250] },
        )
        .not.toBe('')
      await expect(panel.getByText('次回の実行').first()).toBeVisible()
      await expect(panel.getByText('· 停止中')).toHaveCount(0)
      reservationRowText = ((await panel.textContent().catch(() => '')) ?? '')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, 300)
      // Record the un-cancellable pollution: no fake-cancel fixture and no
      // cancel control on the reservation row (generator probe); finally
      // disables the switch and this row remains until fired/stack wipe.
      test.info().annotations.push({
        type: 'reservation-pollution-67',
        description:
          'reservation remains (no cancel tool/UI path): ' +
          JSON.stringify(reservationRowText) +
          '; schedule_task switch disabled to baseline in finally',
      })
      await expect(page.getByText('エージェントに接続できません')).toHaveCount(0)
      expect(pageErrors).toEqual([])
    } finally {
      // Disable schedule_task back to baseline (polled). The reservation
      // itself cannot be cancelled from the browser (see annotation above).
      try {
        await restoreScheduleSwitch()
      } catch {
        // Best-effort restore only; the original failure stays the signal.
      }
      await fakeControl({ delayMs: 0 }).catch(() => {})
    }
  })

  // Part B moved to round-3 scenario 86
  // (e2e/full/profile/86-scheduled-run-kind.spec.ts): its 60s
  // fake-schedule60 reservation fires and asserts the scheduled-run
  // transcript kind '予約で起動 · HH:mm' (§5) with a bounded 240s poll and
  // mandatory cancel cleanup. This block is kept as a pointer only and
  // intentionally carries NO assertions (no sleep-pass here either).
  test.fixme('Scheduled-run kind 予約で起動 - covered by scenario 86 (86-scheduled-run-kind.spec.ts)', async () => {})
})
