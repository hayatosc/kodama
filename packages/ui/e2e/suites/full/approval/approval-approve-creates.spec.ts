import { expect, test, type Page } from '@playwright/test'
import {
  ensureWorkspace,
  expectCreateAgentDecision,
  fakeControl,
  fakeState,
  userPillCount,
  waitIdle,
  waitTranscriptLoaded,
} from '../../../support/boot.ts'

const SEEDED_KEY = 'sk-fake-e2e-key-0123456789'
const DISPLAY_NAME = 'ProbeFiftySeven'
const MESSAGE = `[e2e:create] ${DISPLAY_NAME}`
const HEADING = 'エージェントの作成には承認が必要です'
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
    const sidebarNav = page.getByRole('navigation', { name: 'エージェント' })
    const probeSidebarButton = sidebarNav.getByRole('link').filter({ hasText: DISPLAY_NAME })
    const kodamaSidebarButton = sidebarNav.getByRole('link').filter({ hasText: 'Kodama' })
    const card = page.locator('[data-slot="approval-request"]').filter({ hasText: DISPLAY_NAME })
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
    const probeRow = agentsTable.getByRole('row').filter({ hasText: DISPLAY_NAME })
    const kodamaRow = agentsTable.getByRole('row').filter({ hasText: 'Kodama' })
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
      await expect(agentsTable).toHaveAttribute('aria-busy', 'false')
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
        .poll(async () => userPillCount(page, DISPLAY_NAME), { timeout: 30_000, intervals: [250] })
        .toBe(1)
      await waitIdle(page)
      expect(await userPillCount(page, DISPLAY_NAME)).toBe(1)
      await expect(card).toBeVisible({ timeout: 30_000 })
      await expect(cardHeading).toBeVisible()
      const feed = panel.locator('[data-slot=activity-feed]')
      const pending = feed.getByRole('button').filter({ hasText: MESSAGE })
      const mainAgent = page
        .locator('[data-slot="sidebar"] [data-agent-id]')
        .filter({ hasText: 'メイン' })
      await expect(mainAgent).toContainText('確認待ち')
      await expect(pending).toContainText('確認待ち')
      await expect(pending).toContainText('エージェントの作成')
      await pending.click()
      await expect(page.locator('[data-entry-key]').filter({ has: card })).toBeFocused()
      await expect(cardHeading).toBeInViewport()
      await expect(card).toContainText('モデルは GPT-6 Luna')
      await expect(card.locator('pre')).toBeHidden()
      await card.getByText('作成内容の詳細').click()
      await expect(card.locator('pre')).toBeVisible()
      await expect(card.locator('pre')).toContainText('"displayName": "ProbeFiftySeven"')
      await expect(card.locator('pre')).not.toContainText('"slug"')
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
        const transcript = page.locator('[data-slot="transcript"]')
        const status = transcript
          .getByText('エージェントの作成 · 承認しました', { exact: true })
          .last()
        await expect(status).toBeVisible()
        await expect(transcript).toHaveText(
          /エージェントの作成 · 承認しました[\s\S]*A separate request while approval is pending/,
        )
        await page.reload()
        await waitTranscriptLoaded(page)
        await expect(status).toBeVisible()
        await expect(page.getByRole('button', { name: '停止', exact: true })).toBeVisible()
        await expect(page.getByRole('group', { name: 'キュー', exact: true })).toHaveCount(0)
      } finally {
        await fakeControl({ hold: false })
      }
      await expectCreateAgentDecision(page, MESSAGE)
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
      await expect(probeRow.getByText('適用済み', { exact: true })).toBeVisible()
      await probeRow.getByRole('link', { name: DISPLAY_NAME, exact: true }).click()
      await expect(settingsDialog.getByText('バージョン 1 で動作中', { exact: true })).toBeVisible()
      await page.keyboard.press('Escape')
      await expect(settingsDialog).toBeHidden()
      await expectCreateAgentDecision(page, MESSAGE)
      expect(await userPillCount(page, DISPLAY_NAME)).toBe(1)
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
                  call.lastUserText.includes(`"displayName":"${DISPLAY_NAME}"`),
              ).length
          },
          { timeout: 60_000, intervals: [250] },
        )
        .toBe(1)
      await expect(pending).toContainText('承認しました')
      await expect(pending).not.toContainText('確認待ち')
      await expect(mainAgent).not.toContainText('確認待ち')
      await expect(feed.getByText(/の承認を依頼しました/)).toHaveCount(0)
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
