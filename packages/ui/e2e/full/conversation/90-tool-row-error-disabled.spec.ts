/**
 * Tool-row error state via a disabled schedule_task emission (§5).
 *
 * Generator probe verified the flow end to end on the seeded stack with
 * NO toggling: baseline ツール tab shows schedule_task unchecked with its
 * policy select disabled at 許可 (never toggled in this scenario), and
 * '[e2e:schedule] ERR90TOKEN instruction' completes idle with the fake
 * echo exactly once and exactly one user pill (baseline-delta, token-
 * scoped). The harness refuses the unavailable tool before execution:
 * observed wording (recorded here only, NEVER asserted - exact internal
 * error text is not asserted) was '<harness> [error] Tool schedule_task
 * is not available </harness>'. The resulting tool row is a native
 * <details data-state="error"> closed by default; its summary reads
 * 'schedule_task 失敗 0.0s' (sr-only 失敗 state + duration). Expanded, it
 * shows 引数 JSON, an エラー heading, and a single non-empty error <pre>
 * line, with NO 結果 section and no approval card. 詳細 > 予約 is asserted
 * token-scoped only (ERR90TOKEN absent from the panel): serial runs may
 * already carry scenario 67's 3600s reservation, so global emptiness
 * ('予約はありません') is never asserted here. Switch baseline is
 * re-verified at the end; nothing to clean up. Standalone under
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

const SEEDED_KEY = 'sk-fake-e2e-key-0123456789'
const TOKEN = 'ERR90TOKEN'
const MESSAGE = '[e2e:schedule] ERR90TOKEN instruction'

test.describe.serial('§5 Conversation, transcript, markdown and tools', () => {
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

  test('Tool-row error state via disabled schedule_task emission', async () => {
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
    // Token-scoped error row: the args JSON carries ERR90TOKEN, and the
    // row must be in the error state (data-state=error, sr-only 失敗).
    const scheduleRow = transcript
      .locator('details[data-slot="tool-call"][data-state="error"]')
      .filter({ hasText: TOKEN })
      .first()
    const scheduleSummary = scheduleRow.locator('summary').first()
    const approvalCard = page
      .locator('[data-slot="approval-request"]')
      .filter({ hasText: 'schedule_task' })

    const countInTranscript = (text: string, needle: string): number =>
      text.split(needle).length - 1
    const transcriptText = async (): Promise<string> =>
      (await transcript.textContent().catch(() => '')) ?? ''
    const openToolsTab = async (): Promise<void> => {
      await toolsTab.click()
      await expect(toolsTab).toHaveAttribute('aria-selected', 'true')
      await expect(toolsPanel).toBeVisible()
    }
    const expectBaselineSwitch = async (): Promise<void> => {
      await expect
        .poll(async () => scheduleSwitch.isChecked().catch(() => null), {
          timeout: 30_000,
          intervals: [250],
        })
        .toBe(false)
      await expect
        .poll(async () => scheduleSelect.isDisabled().catch(() => null), {
          timeout: 30_000,
          intervals: [250],
        })
        .toBe(true)
      await expect(scheduleSelect).toHaveValue('allow')
    }

    try {
      // 1. Fresh seeded full-suite stack. Verify baseline WITHOUT toggling anything: ツール tab schedule_task switch unchecked, select disabled at 許可 (round-3 session-verified). Send '[e2e:schedule] ERR90TOKEN instruction' from Kodama; poll pill delta, then waitIdle (round-3 probed end-to-end with the existing fake - no new fixture).
      await expect(panel).toBeVisible()
      await openToolsTab()
      await expect(scheduleSwitch).toBeEnabled()
      await expectBaselineSwitch()
      const tokenPillsBefore = await userPillCount(page, TOKEN)
      const echoesBefore = countInTranscript(
        await transcriptText(),
        'fake-answer[[e2e:schedule] ERR90TOKEN instruction]',
      )
      await composer.fill(MESSAGE)
      await composer.press('Enter')
      // Poll pill/echo deltas before waitIdle (false-idle guard: right after
      // Enter the run may not be visible yet, so waitIdle alone could lie).
      await expect
        .poll(async () => (await userPillCount(page, TOKEN)) - tokenPillsBefore, {
          timeout: 60_000,
          intervals: [250],
        })
        .toBe(1)
      await expect
        .poll(
          async () =>
            countInTranscript(
              await transcriptText(),
              'fake-answer[[e2e:schedule] ERR90TOKEN instruction]',
            ) - echoesBefore,
          { timeout: 60_000, intervals: [250] },
        )
        .toBe(1)
      await waitIdle(page)
      expect(await userPillCount(page, TOKEN)).toBe(tokenPillsBefore + 1)
      await expect(composer).toBeEnabled()
      await expect(approvalCard).toHaveCount(0)

      // 2. Inspect the schedule_task tool row before expanding, then click its summary to expand.
      // Closed by default (native <details>): poll the summary text (tool
      // name + sr-only 失敗 + duration, observed 'schedule_task 失敗 0.0s')
      // and prove the error body is hidden before expanding.
      await expect
        .poll(
          async () => {
            const text = ((await scheduleSummary.textContent().catch(() => '')) ?? '').replace(
              /\s+/g,
              ' ',
            )
            return text.includes('schedule_task') && text.includes('失敗') && /\d+\.\ds/.test(text)
              ? text
              : ''
          },
          { timeout: 60_000, intervals: [250] },
        )
        .not.toBe('')
      await expect(scheduleRow).toBeVisible()
      await expect(scheduleRow.getByText('エラー', { exact: true })).toBeHidden()
      await scheduleSummary.click()
      await expect(scheduleRow.getByText('引数', { exact: true }).first()).toBeVisible()
      await expect(scheduleRow.getByText('エラー', { exact: true })).toBeVisible()
      // Error body (observed): rendered as a generic element carrying the harness
      // '[error]' marker, NOT a <pre> (the row's only <pre> is the multiline 引数
      // JSON). Assert a non-empty [error] element exists; the exact internal wording
      // is never asserted (see the module comment for the observed text).
      const errorBody = scheduleRow.getByText(/\[error\]/).first()
      await expect(errorBody).toBeVisible()
      await expect
        .poll(async () => ((await errorBody.textContent().catch(() => '')) ?? '').trim().length, {
          timeout: 30_000,
          intervals: [250],
        })
        .toBeGreaterThan(0)
      // No 結果 section on an error row.
      await expect(scheduleRow.getByText('結果', { exact: true })).toHaveCount(0)
      // 詳細 > 予約: token-scoped absence only (baseline-delta). A serial
      // run may already carry scenario 67's 3600s reservation, so global
      // emptiness is never asserted; ERR90TOKEN must simply be absent.
      await detailsTab.click()
      await expect(detailsTab).toHaveAttribute('aria-selected', 'true')
      await expect(panel.getByRole('heading', { name: '予約' })).toBeVisible()
      await expect(panel.getByText(TOKEN)).toHaveCount(0)
      await expect(page.getByText('エージェントに接続できません')).toHaveCount(0)
      expect(pageErrors).toEqual([])

      // 3. No cleanup needed/erred state to restore: verify schedule_task switch still unchecked + select disabled, fakeControl({delayMs:0}) reset.
      await openToolsTab()
      await expectBaselineSwitch()
    } finally {
      await fakeControl({ delayMs: 0 }).catch(() => {})
    }
  })
})
