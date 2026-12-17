import { expect, test, type Page } from '@playwright/test'
import {
  ensureWorkspace,
  fakeControl,
  userPillCount,
  waitIdle,
  waitTranscriptLoaded,
} from '../../../support/boot.ts'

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
    const toolsTab = tabs.getByRole('tab', { name: 'できること' })
    const detailsTab = tabs.getByRole('tab', { name: '詳細' })
    const toolsPanel = panel.getByRole('tabpanel', { name: 'できること' })
    const scheduleSwitch = toolsPanel.getByRole('switch', {
      name: 'タスクの予約・定期実行',
      exact: true,
    })
    const transcript = page.locator('[data-slot="transcript"]')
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
    const setSchedule = async (enabled: boolean): Promise<void> => {
      await openToolsTab()
      if ((await scheduleSwitch.isChecked()) === enabled) return
      const saved = page.waitForResponse((response) =>
        new URL(response.url()).pathname.endsWith('/saveSettings'),
      )
      await scheduleSwitch.setChecked(enabled)
      expect((await saved).ok()).toBe(true)
    }

    try {
      await setSchedule(false)
      await expect(scheduleSwitch).not.toBeChecked()
      const tokenPillsBefore = await userPillCount(page, TOKEN)
      const echoesBefore = countInTranscript(
        await transcriptText(),
        'fake-answer[[e2e:schedule] ERR90TOKEN instruction]',
      )
      await composer.fill(MESSAGE)
      await composer.press('Enter')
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
      const errorBody = scheduleRow.getByText(/\[error\]/).first()
      await expect(errorBody).toBeVisible()
      await expect
        .poll(async () => ((await errorBody.textContent().catch(() => '')) ?? '').trim().length, {
          timeout: 30_000,
          intervals: [250],
        })
        .toBeGreaterThan(0)
      await expect(scheduleRow.getByText('結果', { exact: true })).toHaveCount(0)
      await detailsTab.click()
      await expect(detailsTab).toHaveAttribute('aria-selected', 'true')
      await expect(panel.getByRole('heading', { name: '予約' })).toBeVisible()
      await expect(panel.getByText(TOKEN)).toHaveCount(0)
      await expect(page.getByText('エージェントに接続できません')).toHaveCount(0)
      expect(pageErrors).toEqual([])

      await openToolsTab()
      await expect(scheduleSwitch).not.toBeChecked()
    } finally {
      await fakeControl({ delayMs: 0 }).catch(() => {})
      await setSchedule(true)
    }
  })
})
