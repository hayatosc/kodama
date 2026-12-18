import { expect, test, type Page } from '@playwright/test'
import {
  ensureWorkspace,
  fakeControl,
  fakeState,
  userPillCount,
  waitIdle,
  waitTranscriptLoaded,
} from '../../../support/boot.ts'
import { setConfirmation } from '../../../support/confirmation.ts'

const TOKEN = 'SCHED99TOKEN'
const MESSAGE = '[e2e:schedule60] SCHED99TOKEN scheduled failure probe'
const INSTRUCTION = 'SCHED99TOKEN scheduled failure probe'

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
    const toolsTab = tabs.getByRole('tab', { name: 'できること' })
    const detailsTab = tabs.getByRole('tab', { name: '詳細' })
    const toolsPanel = panel.getByRole('tabpanel', { name: 'できること' })
    const transcript = page.locator('[data-slot="transcript"]')
    const activityFeed = panel.locator('[data-slot="activity-feed"]')
    const sidebarNav = page.getByRole('navigation', { name: 'エージェント' })
    const kodamaMainButton = sidebarNav.getByRole('link').filter({ hasText: 'Kodama' })
    const schedule = toolsPanel.getByRole('switch', { name: 'タスクの予約・定期実行' })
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
    let taskId = ''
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
      await expect(panel).toBeVisible()
      await openToolsTab()
      await expect(schedule).toBeChecked()
      await setConfirmation(toolsPanel, 'allow')
      await expect(toolsPanel.getByRole('button', { name: '保存' })).toHaveCount(0)
      await openDetailsTab()
      await expect(panel.getByRole('heading', { name: 'アクティビティ' })).toBeVisible()
      const activityBaseline = await activityTexts()
      const failedBaselineCount = failedScheduleRows(activityBaseline).length
      const reservationBaselineText = await panelText()
      expect(reservationBaselineText.includes(TOKEN)).toBe(false)
      test.info().annotations.push({
        type: 'd16-main-button-99-before',
        description:
          'Kodama main button before firing: ' +
          JSON.stringify(await mainButtonText()) +
          ' (D16: Sidebar main slot badge state is annotation only, never encoded as intended)',
      })

      const pillsBefore = await userPillCount(page, TOKEN)
      const echoesBefore = countInTranscript(
        await transcriptText(),
        'fake-answer[[e2e:schedule60] SCHED99TOKEN',
      )
      const resultsBefore = countInTranscript(await transcriptText(), '結果')
      await composer.fill(MESSAGE)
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
      const baselineCallCount = (await fakeState()).calls.length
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
      await expect
        .poll(async () => /\d{1,2}\/\d{1,2} \d{2}:\d{2} に1回/.test(await panelText()), {
          timeout: 30_000,
          intervals: [500],
        })
        .toBe(true)
      await expect(panel.getByText('次回の実行').first()).toBeVisible()
      await expect(panel.getByText('予約はありません')).toHaveCount(0)
      await expect(panel.getByText('· 停止中')).toHaveCount(0)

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

      await openDetailsTab()
      await expect(panel.getByRole('heading', { name: 'アクティビティ' })).toBeVisible()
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
      expect(await userPillCount(page, TOKEN)).toBe(pillsBefore + 1)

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
      expect(await userPillCount(page, TOKEN)).toBe(pillsBefore + 1)
      await kodamaMainButton.first().click()
      await expect(page.getByRole('main', { name: 'Kodama との会話' })).toBeVisible({
        timeout: 30_000,
      })
      await expect(composer).toBeEnabled()
      await expect(page.getByText('エージェントに接続できません')).toHaveCount(0)
      expect(pageErrors).toEqual([])
    } finally {
      try {
        await fakeControl({ failNext401: 0, delayMs: 0, chunkDelayMs: 0 })
      } catch {}
      try {
        await cancelReservationIfStillPresent()
      } catch {}
      await openToolsTab()
      await setConfirmation(toolsPanel, 'standard')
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
      await openToolsTab()
      await expect(toolsPanel.getByRole('radio', { name: '重要な操作のみ確認する' })).toBeChecked()
    }
  })
})
