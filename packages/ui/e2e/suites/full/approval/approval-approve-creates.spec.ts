import { expect, test, type Page } from '@playwright/test'
import {
  ensureWorkspace,
  fakeControl,
  fakeState,
  userPillCount,
  waitIdle,
  waitTranscriptLoaded,
} from '../../../support/boot.ts'

const SEEDED_KEY = 'sk-fake-e2e-key-0123456789'
const SLUG = 'probe57'
const DISPLAY_NAME = 'ProbeFiftySeven'
const MESSAGE = '[e2e:create] ProbeFiftySeven | probe57'
const HEADING = 'create_agent の実行に承認が必要です'
const DELETE_BODY = '実行中の処理をすべて止め、7日後に設定・記憶・履歴・ファイルを削除します。'

test.describe.serial('A. Approval card via fake create_agent (round-1 scenario 08)', () => {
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

  test('Approval approve creates the agent exactly once (cleanup delete)', async () => {
    test.setTimeout(600_000)
    const panel = page.getByRole('complementary', { name: 'エージェントの詳細' })
    const composer = page.getByRole('textbox', { name: 'Kodamaにメッセージ', exact: true })
    const transcript = page.locator('[data-slot="transcript"]')
    const sidebarNav = page.getByRole('navigation', { name: 'エージェント' })
    const probeSidebarButton = sidebarNav.getByRole('link').filter({ hasText: DISPLAY_NAME })
    const kodamaSidebarButton = sidebarNav.getByRole('link').filter({ hasText: 'Kodama' })
    const card = page.locator('[data-slot="approval-request"]').filter({ hasText: SLUG })
    const cardHeading = card.getByRole('heading', { name: HEADING })
    const denyButton = card.getByRole('button', { name: '拒否', exact: true })
    const approveButton = card.getByRole('button', { name: '承認', exact: true })
    const settingsButton = page.getByRole('button', { name: '設定', exact: true })
    const settingsNav = page.getByRole('navigation', { name: '設定の項目' })
    const settingsDialog = page
      .locator('dialog')
      .filter({ has: page.locator('nav[aria-label="設定の項目"]') })
    const agentsRegion = page.getByRole('region', { name: 'エージェント一覧' })
    const agentsTable = agentsRegion.getByRole('table')
    const probeRow = agentsTable.getByRole('row').filter({ hasText: SLUG })
    const kodamaRow = agentsTable.getByRole('row').filter({ hasText: 'assistant' })
    const deleteDialog = page
      .getByRole('alertdialog')
      .filter({ hasText: '7日後に設定・記憶・履歴・ファイルを削除します' })
    const deleteToast = settingsDialog.getByText(DISPLAY_NAME + ' は削除予定です').first()
    let deleted = false

    const openAgentsSection = async (): Promise<void> => {
      if (!(await settingsDialog.isVisible().catch(() => false))) {
        await settingsButton.click()
        await expect(settingsDialog).toBeVisible()
      }
      await settingsNav.getByRole('button', { name: 'エージェント', exact: true }).click()
      await expect(agentsRegion).toBeVisible()
      await expect(agentsTable).toBeVisible()
    }
    const deleteProbeAgent = async (): Promise<void> => {
      await openAgentsSection()
      await expect(probeRow).toBeVisible()
      await probeRow.getByRole('button', { name: '削除', exact: true }).first().click()
      await expect(deleteDialog).toBeVisible()
      await expect(deleteDialog).toContainText(DELETE_BODY)
      await deleteDialog.getByRole('button', { name: '削除', exact: true }).click()
      await expect(deleteToast).toBeVisible()
      await expect
        .poll(
          async () => {
            const text = ((await probeRow.textContent().catch(() => '')) ?? '').trim()
            return text.includes('削除待ち') && text.includes('に削除') ? text : ''
          },
          { timeout: 60_000, intervals: [250] },
        )
        .not.toBe('')
      await expect(kodamaRow.getByRole('cell').nth(1)).toHaveText('稼働中')
      await expect(kodamaRow.getByRole('button', { name: '削除', exact: true })).toHaveCount(0)
      deleted = true
    }

    const callsBefore = (await fakeState()).calls.length
    try {
      await composer.fill(MESSAGE)
      await composer.press('Enter')
      await expect
        .poll(async () => userPillCount(page, SLUG), { timeout: 30_000, intervals: [250] })
        .toBe(1)
      await waitIdle(page)
      expect(await userPillCount(page, SLUG)).toBe(1)
      await expect(card).toBeVisible({ timeout: 30_000 })
      await expect(cardHeading).toBeVisible()
      await expect(card).toContainText('New agent: model openai/gpt-6-luna')
      await expect(card.locator('pre')).toContainText('"displayName": "ProbeFiftySeven"')
      await expect(card.locator('pre')).toContainText('"slug": "probe57"')
      await expect
        .poll(
          async () => {
            const text = ((await card.textContent().catch(() => '')) ?? '').trim()
            return /期限 \d{1,2}\/\d{1,2} \d{2}:\d{2}/.test(text) ? text : ''
          },
          { timeout: 30_000, intervals: [250] },
        )
        .not.toBe('')
      await expect(denyButton).toBeEnabled()
      await expect(approveButton).toBeEnabled()
      const pendingCalls = (await fakeState()).calls
        .slice(callsBefore)
        .filter((call) => call.lastUserText.includes(MESSAGE))
      expect(pendingCalls.map((call) => call.kind)).toEqual(['tool'])
      const approvalEchoesBefore =
        ((await transcript.textContent()) ?? '').split(
          'fake-answer[[Event source=approval (create_agent)]',
        ).length - 1
      await card.getByRole('radio', { name: /^ウェブのみ/ }).check()
      await fakeControl({ hold: true })
      try {
        const question = 'A separate request while approval is pending'
        await composer.fill(question)
        await composer.press('Enter')
        await expect
          .poll(async () =>
            (await fakeState()).calls.some(
              (call) => call.status === 'started' && call.lastUserText.includes(question),
            ),
          )
          .toBe(true)
        await approveButton.click()
        await expect.poll(async () => card.count(), { timeout: 30_000, intervals: [250] }).toBe(0)
        await page.reload()
        await waitTranscriptLoaded(page)
        await expect(page.getByRole('button', { name: '停止', exact: true })).toBeVisible()
        await expect(page.getByRole('group', { name: 'キュー', exact: true })).toHaveCount(0)
      } finally {
        await fakeControl({ hold: false })
      }
      await expect
        .poll(
          async () => {
            const text = (await transcript.textContent()) ?? ''
            return (
              text.split('fake-answer[[Event source=approval (create_agent)]').length -
              1 -
              approvalEchoesBefore
            )
          },
          { timeout: 60_000, intervals: [250] },
        )
        .toBe(1)
      await waitIdle(page)
      await expect(composer).toBeEnabled()
      await expect(page.getByText('すでに承認されています')).toHaveCount(0)

      await expect
        .poll(async () => probeSidebarButton.count(), { timeout: 60_000, intervals: [250] })
        .toBe(1)
      await expect(probeSidebarButton).toContainText('稼働中')
      await expect(kodamaSidebarButton).toContainText('メイン')
      await openAgentsSection()
      await expect.poll(async () => probeRow.count(), { timeout: 60_000, intervals: [250] }).toBe(1)
      await expect(probeRow.getByRole('cell').nth(1)).toHaveText('稼働中')
      await expect(probeRow.getByRole('cell').nth(2)).toContainText('適用済み')
      await probeRow.getByRole('link', { name: DISPLAY_NAME, exact: true }).click()
      await expect(settingsDialog.getByText('適用済み 1 / 最新 1', { exact: true })).toBeVisible()
      await page.keyboard.press('Escape')
      await expect(settingsDialog).toBeHidden()
      await expect
        .poll(
          async () => {
            const text = (await transcript.textContent()) ?? ''
            return (
              text.split('fake-answer[[Event source=approval (create_agent)]').length -
              1 -
              approvalEchoesBefore
            )
          },
          { timeout: 60_000, intervals: [250] },
        )
        .toBe(1)
      expect(await userPillCount(page, SLUG)).toBe(1)
      await expect
        .poll(
          async () => {
            const state = await fakeState().catch(() => null)
            if (state === null) return -1
            return state.calls
              .slice(callsBefore)
              .filter(
                (call) =>
                  call.kind === 'tool' &&
                  call.status === 'completed' &&
                  call.lastUserText.includes('Operator approved deferred tool call') &&
                  call.lastUserText.includes('"slug":"probe57"'),
              ).length
          },
          { timeout: 60_000, intervals: [250] },
        )
        .toBe(1)
      await expect(panel.getByText('Approval requested for create_agent').first()).toBeVisible({
        timeout: 30_000,
      })
      await expect(page.getByText('エージェントに接続できません')).toHaveCount(0)
      await probeSidebarButton.click()
      await expect(page.getByRole('textbox', { name: `${DISPLAY_NAME}にメッセージ` })).toBeVisible()
      await panel.getByRole('tab', { name: 'できること' }).click()
      await expect(panel.getByRole('switch', { name: 'ウェブ検索・閲覧' })).toBeChecked()
      await expect(panel.getByRole('switch', { name: 'コードの実行' })).not.toBeChecked()
      await expect(panel.getByRole('switch', { name: 'エージェントの作成' })).not.toBeChecked()
      await kodamaSidebarButton.click()
      await expect(composer).toBeEnabled()
      expect(pageErrors).toEqual([])

      await deleteProbeAgent()
    } finally {
      try {
        if (!deleted) {
          await openAgentsSection()
          if ((await probeRow.count().catch(() => 0)) > 0) {
            await deleteProbeAgent()
          }
        }
      } catch {}
      try {
        if (await settingsDialog.isVisible().catch(() => false)) {
          await page.keyboard.press('Escape').catch(() => {})
          await expect(settingsDialog)
            .toBeHidden({ timeout: 30_000 })
            .catch(() => {})
        }
        if ((await card.count().catch(() => 0)) > 0) {
          await denyButton.click()
          await expect.poll(async () => card.count(), { timeout: 30_000, intervals: [250] }).toBe(0)
        }
      } catch {}
      await fakeControl({ delayMs: 0 }).catch(() => {})
    }
    expect(deleted).toBe(true)
  })
})
