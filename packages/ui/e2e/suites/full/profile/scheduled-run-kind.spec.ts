import { expect, test, type Page } from '@playwright/test'
import {
  ensureWorkspace,
  fakeControl,
  reservationId,
  userPillCount,
  waitIdle,
  waitTranscriptLoaded,
} from '../../../support/boot.ts'
import { setConfirmation } from '../../../support/confirmation.ts'

const TOKEN = 'SCHED86TOKEN'
const MESSAGE = '[e2e:schedule60] SCHED86TOKEN scheduled probe instruction'
const INSTRUCTION = 'SCHED86TOKEN scheduled probe instruction'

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
    const toolsTab = tabs.getByRole('tab', { name: 'できること' })
    const detailsTab = tabs.getByRole('tab', { name: '詳細' })
    const toolsPanel = panel.getByRole('tabpanel', { name: 'できること' })
    const transcript = page.locator('[data-slot="transcript"]')
    const reservations = panel.getByRole('region', { name: '予約', exact: true })
    const activityFeed = panel.locator('[data-slot="activity-feed"]')
    const schedule = toolsPanel.getByRole('switch', { name: 'タスクの予約・定期実行' })
    const countInTranscript = (text: string, needle: string): number =>
      text.split(needle).length - 1
    const transcriptText = async (): Promise<string> =>
      (await transcript.textContent().catch(() => '')) ?? ''
    const panelText = async (): Promise<string> => {
      const text = (await reservations.textContent().catch(() => '')) ?? ''
      return text.replace(/\s+/g, ' ').trim()
    }
    const activityTexts = async (): Promise<string[]> =>
      (await activityFeed.locator('li[data-source="schedule"]').allTextContents()).map((text) =>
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
      await expect(cancelRow).toContainText('取り消し済み')
      await expect(cancelRow).not.toContainText(taskId)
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
      const reservationBaselineText = await panelText()
      expect(reservationBaselineText.includes(TOKEN)).toBe(false)

      const pillsBefore = await userPillCount(page, TOKEN)
      const runs = transcript.getByText(/予約で起動 · \d{2}:\d{2}/)
      const runsBefore = await runs.count()
      const echoesBefore = countInTranscript(
        await transcriptText(),
        'fake-answer[[e2e:schedule60] SCHED86TOKEN',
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
        page.locator('[data-slot="approval-request"]').filter({ hasText: 'タスクの予約' }),
      ).toHaveCount(0)
      expect(await userPillCount(page, TOKEN)).toBe(pillsBefore + 1)
      const scheduleRow = transcript.locator('details').filter({ hasText: 'タスクの予約' }).last()
      await expect(scheduleRow).toBeVisible()
      await scheduleRow.locator('summary').first().click()
      await expect(scheduleRow.getByText('結果', { exact: true })).toBeVisible()
      await expect(scheduleRow).toContainText(INSTRUCTION)
      await expect(scheduleRow).toContainText('予約済み')
      await expect(scheduleRow).toContainText(/\d{1,2}\/\d{1,2} \d{2}:\d{2} に1回/)
      taskId = await reservationId(MESSAGE)
      expect(taskId).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i)
      await expect(scheduleRow).not.toContainText(taskId)
      await openDetailsTab()
      await expect
        .poll(async () => (await panelText()).includes(TOKEN), {
          timeout: 60_000,
          intervals: [500],
        })
        .toBe(true)
      await expect(reservations.getByText(INSTRUCTION).first()).toBeVisible()
      await expect
        .poll(
          async () => /次回の実行\s*(?:明日\s*)?\d{2}:\d{2}\s*· 1回のみ/.test(await panelText()),
          {
            timeout: 30_000,
            intervals: [500],
          },
        )
        .toBe(true)
      await expect(panel.getByText('次回の実行').first()).toBeVisible()
      await expect(panel.getByText('予約はありません')).toHaveCount(0)
      await expect(reservations.getByText(/停止中/)).toHaveCount(0)

      await expect(runs).toHaveCount(runsBefore + 1, { timeout: 240_000 })
      await waitIdle(page)
      await expect(runs.last()).toBeVisible()
      const scheduledAssistant = transcript
        .locator('[data-role="assistant"]')
        .filter({ hasText: TOKEN })
        .filter({ hasText: taskId })
      await expect
        .poll(async () => scheduledAssistant.count(), { timeout: 60_000, intervals: [500] })
        .toBe(1)
      await expect(scheduledAssistant.first()).toBeVisible()
      await expect(scheduledAssistant.first()).toContainText(TOKEN)
      expect(await userPillCount(page, TOKEN)).toBe(pillsBefore + 1)
      await page.reload()
      await waitTranscriptLoaded(page)
      await waitIdle(page)
      await expect(runs).toHaveCount(runsBefore + 1, { timeout: 60_000 })
      await expect
        .poll(async () => scheduledAssistant.count(), { timeout: 60_000, intervals: [500] })
        .toBe(1)
      expect(await userPillCount(page, TOKEN)).toBe(pillsBefore + 1)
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
      try {
        await cancelReservationIfStillPresent()
      } catch {}
      try {
        await openToolsTab()
        await setConfirmation(toolsPanel, 'standard')
      } catch {}
      await fakeControl({ delayMs: 0 }).catch(() => {})
    }
  })

  test('A reservation can be paused, resumed and cancelled without asking the agent', async () => {
    test.setTimeout(300_000)
    const composer = page.getByRole('textbox', { name: 'Kodamaにメッセージ', exact: true })
    const panel = page.getByRole('complementary', { name: 'エージェントの詳細' })
    const tabs = panel.getByRole('tablist', { name: '表示する内容' })
    const toolsPanel = panel.getByRole('tabpanel', { name: 'できること' })
    const reservations = panel.getByRole('region', { name: '予約', exact: true })
    const instruction = 'SCHEDCANCEL operator cancel probe'
    try {
      await tabs.getByRole('tab', { name: 'できること' }).click()
      await setConfirmation(toolsPanel, 'allow')
      await composer.fill(`[e2e:schedule-cron] ${instruction}`)
      await composer.press('Enter')
      await tabs.getByRole('tab', { name: '詳細' }).click()
      const cancel = reservations.getByRole('button', { name: `${instruction}を取り消す` })
      const pause = reservations.getByRole('button', { name: `${instruction}を停止` })
      const resume = reservations.getByRole('button', { name: `${instruction}を再開` })
      await pause.click({ timeout: 60_000 })
      await expect(reservations.getByText(/停止中/)).toBeVisible()
      await expect(resume).toBeFocused()
      await resume.click()
      await expect(reservations.getByText('次回の実行')).toBeVisible()
      await expect(pause).toBeFocused()
      await cancel.click()
      await expect(cancel).toHaveCount(0)
      const notices = page.getByRole('region', { name: '通知' })
      await notices.getByRole('button', { name: '元に戻す' }).click()
      await expect(notices.getByText('予約を元に戻しました')).toBeVisible()
      await cancel.click()
      await expect(cancel).toHaveCount(0)
      await waitIdle(page)
      expect(pageErrors).toEqual([])
    } finally {
      await tabs.getByRole('tab', { name: 'できること' }).click()
      await setConfirmation(toolsPanel, 'standard')
    }
  })
})
