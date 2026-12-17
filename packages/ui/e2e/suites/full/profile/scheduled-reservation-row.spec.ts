import { expect, test, type Page } from '@playwright/test'
import {
  ensureWorkspace,
  fakeControl,
  userPillCount,
  waitIdle,
  waitTranscriptLoaded,
} from '../../../support/boot.ts'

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
    const toolsTab = tabs.getByRole('tab', { name: 'できること' })
    const detailsTab = tabs.getByRole('tab', { name: '詳細' })
    const toolsPanel = panel.getByRole('tabpanel', { name: 'できること' })
    const scheduleSwitch = toolsPanel.getByRole('switch', { name: 'タスクの予約・定期実行' })
    const transcript = page.locator('[data-slot="transcript"]')
    const scheduleCard = page
      .locator('[data-slot="approval-request"]')
      .filter({ hasText: 'schedule_task' })
    const standard = toolsPanel.getByRole('radio', { name: '重要な操作のみ確認する' })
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
    const restoreScheduleSwitch = async (): Promise<void> => {
      await openToolsTab()
      await standard.check()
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
      await expect(standard).toBeChecked()
    }

    try {
      await expect(panel).toBeVisible()
      await openToolsTab()
      await expect(scheduleSwitch).toBeEnabled()
      await expect(scheduleSwitch).toBeChecked()
      await expect(standard).toBeChecked()
      await toolsPanel.getByRole('radio', { name: 'すべて許可する' }).check()
      await expect(toolsPanel.getByRole('button', { name: '保存' })).toHaveCount(0)

      const tokenPillsBefore = await userPillCount(page, TOKEN)
      const resultWordsBefore = countInTranscript(await transcriptText(), '結果')
      const scheduleEchoesBefore = countInTranscript(
        await transcriptText(),
        'fake-answer[[e2e:schedule] SCHED67TOKEN',
      )
      await composer.fill(MESSAGE)
      await composer.press('Enter')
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
      const scheduleRow = transcript.locator('details').filter({ hasText: 'schedule_task' }).last()
      await expect(scheduleRow).toBeVisible()
      await scheduleRow.locator('summary').first().click()
      await expect(scheduleRow.getByText('結果').first()).toBeVisible()
      await expect(scheduleRow.getByText('schedule_task').first()).toBeVisible()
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
      test.info().annotations.push({
        type: 'reservation-pollution-67',
        description:
          'reservation remains (no cancel tool/UI path): ' +
          JSON.stringify(reservationRowText) +
          '; standard confirmation restored in finally',
      })
      await expect(page.getByText('エージェントに接続できません')).toHaveCount(0)
      expect(pageErrors).toEqual([])
    } finally {
      try {
        await restoreScheduleSwitch()
      } catch {}
      await fakeControl({ delayMs: 0 }).catch(() => {})
    }
  })

  test.fixme('Scheduled-run kind 予約で起動 - covered by scenario 86 (scheduled-run-kind.spec.ts)', async () => {})
})
