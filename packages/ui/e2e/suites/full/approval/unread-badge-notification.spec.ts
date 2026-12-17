import { expect, test, type Page } from '@playwright/test'
import {
  ensureWorkspace,
  fakeControl,
  userPillCount,
  waitIdle,
  waitTranscriptLoaded,
} from '../../../support/boot.ts'

const SEEDED_KEY = 'sk-fake-e2e-key-0123456789'
const SLUG = 'probe87'
const DISPLAY_NAME = 'Probe87'
const MESSAGE = '[e2e:create] Probe87 | probe87'
const INNER_SLUG = 'probeinner87'
const INNER_MESSAGE = '[e2e:create] ProbeInner87 | probeinner87'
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

  test('Unread badge appears from approval notification on non-main agent and clears on open (D16/D17 fixed)', async () => {
    test.setTimeout(600_000)
    const kodamaComposer = page.getByRole('textbox', { name: 'Kodamaにメッセージ', exact: true })
    const probeComposer = page.getByRole('textbox', {
      name: DISPLAY_NAME + 'にメッセージ',
      exact: true,
    })
    const panel = page.getByRole('complementary', { name: 'エージェントの詳細' })
    const detailsTab = panel
      .getByRole('tablist', { name: '表示する内容' })
      .getByRole('tab', { name: '詳細' })
    const activityFeed = panel.locator('[data-slot="activity-feed"]')
    const transcript = page.locator('[data-slot="transcript"]')
    const sidebarNav = page.getByRole('navigation', { name: 'エージェント' })
    const probeSidebarButton = sidebarNav
      .getByRole('button')
      .filter({ hasText: DISPLAY_NAME })
      .filter({ hasNotText: 'メイン' })
    const kodamaSidebarButton = sidebarNav.getByRole('button').filter({ hasText: 'Kodama' })
    const memorySidebarButton = sidebarNav.getByRole('button').filter({ hasText: 'Memory agent' })
    const card = page.locator('[data-slot="approval-request"]').filter({ hasText: SLUG })
    const innerCard = page.locator('[data-slot="approval-request"]').filter({ hasText: INNER_SLUG })
    const approveButton = card.getByRole('button', { name: '承認', exact: true })
    const innerApproveButton = innerCard.getByRole('button', { name: '承認', exact: true })
    const innerDenyButton = innerCard.getByRole('button', { name: '拒否', exact: true })
    const settingsButton = page.getByRole('button', { name: '設定', exact: true })
    const settingsNav = page.getByRole('navigation', { name: '設定の項目' })
    const settingsDialog = page
      .locator('dialog')
      .filter({ has: page.locator('nav[aria-label="設定の項目"]') })
    const agentsRegion = page.getByRole('region', { name: 'エージェント一覧' })
    const agentsTable = agentsRegion.getByRole('table')
    const probeRow = agentsTable.getByRole('row').filter({ hasText: SLUG })
    const innerRow = agentsTable.getByRole('row').filter({ hasText: INNER_SLUG })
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
    const closeSettings = async (): Promise<void> => {
      if (await settingsDialog.isVisible().catch(() => false)) {
        await page.keyboard.press('Escape')
        await expect(settingsDialog).toBeHidden()
      }
    }
    const countInTranscript = (text: string, needle: string): number =>
      text.split(needle).length - 1
    const transcriptText = async (): Promise<string> =>
      (await transcript.textContent().catch(() => '')) ?? ''
    const approvalEchoCount = async (): Promise<number> =>
      countInTranscript(
        await transcriptText(),
        'fake-answer[[Event source=approval (create_agent)]',
      )
    const rowText = async (button: typeof probeSidebarButton): Promise<string> =>
      (
        (await button
          .first()
          .textContent()
          .catch(() => '')) ?? ''
      ).replace(/\s+/g, '')
    const activityTexts = async (): Promise<string[]> =>
      (
        await activityFeed
          .locator('li')
          .allTextContents()
          .catch(() => [])
      ).map((text) => text.replace(/\s+/g, ' ').trim())
    const openDetailsTab = async (): Promise<void> => {
      await detailsTab.click()
      await expect(detailsTab).toHaveAttribute('aria-selected', 'true')
      await expect(panel.getByRole('heading', { name: 'アクティビティ' })).toBeVisible({
        timeout: 30_000,
      })
    }
    const openConversation = async (button: typeof probeSidebarButton): Promise<void> => {
      await button.first().click()
      await waitTranscriptLoaded(page)
      await waitIdle(page)
    }
    const denyInnerCardIfPresent = async (): Promise<void> => {
      if ((await innerCard.count().catch(() => 0)) === 0) {
        if ((await probeSidebarButton.count().catch(() => 0)) === 0) return
        await openConversation(probeSidebarButton)
      }
      if ((await innerCard.count().catch(() => 0)) > 0) {
        await expect(innerDenyButton).toBeEnabled()
        const deniedEchoesBefore = countInTranscript(
          await transcriptText(),
          'Operator denied deferred tool call',
        )
        await innerDenyButton.click()
        await expect
          .poll(async () => innerCard.count(), { timeout: 30_000, intervals: [250] })
          .toBe(0)
        await expect
          .poll(
            async () =>
              countInTranscript(await transcriptText(), 'Operator denied deferred tool call') -
              deniedEchoesBefore,
            { timeout: 60_000, intervals: [250] },
          )
          .toBe(1)
        await waitIdle(page)
      }
    }
    const deleteProbe87 = async (): Promise<void> => {
      await openAgentsSection()
      if ((await probeRow.count().catch(() => 0)) === 0) {
        deleted = true
        return
      }
      const initialText = (
        (await probeRow
          .first()
          .textContent()
          .catch(() => '')) ?? ''
      ).trim()
      if (initialText.includes('削除待ち')) {
        deleted = true
        return
      }
      await probeRow.getByRole('button', { name: '削除', exact: true }).first().click()
      await expect(deleteDialog).toBeVisible()
      await expect(deleteDialog).toContainText(DELETE_BODY)
      await deleteDialog.getByRole('button', { name: '削除', exact: true }).click()
      await expect(deleteToast).toBeVisible()
      await expect
        .poll(
          async () => {
            if ((await probeRow.count().catch(() => 0)) === 0) return 'gone'
            const text = (
              (await probeRow
                .first()
                .textContent()
                .catch(() => '')) ?? ''
            ).trim()
            return text.includes('削除待ち') && text.includes('に削除') ? text : ''
          },
          { timeout: 60_000, intervals: [250] },
        )
        .not.toBe('')
      await expect(kodamaRow.getByRole('cell').nth(1)).toHaveText('稼働中')
      await expect(kodamaRow.getByRole('button', { name: '削除', exact: true })).toHaveCount(0)
      deleted = true
    }

    try {
      const slugPillsBefore = await userPillCount(page, SLUG)
      await kodamaComposer.fill(MESSAGE)
      await kodamaComposer.press('Enter')
      await expect
        .poll(async () => (await userPillCount(page, SLUG)) - slugPillsBefore, {
          timeout: 30_000,
          intervals: [250],
        })
        .toBe(1)
      await waitIdle(page)
      await expect(card).toBeVisible({ timeout: 30_000 })
      await expect(card.getByRole('heading', { name: HEADING })).toBeVisible()
      await expect(card.locator('pre')).toContainText('"displayName": "Probe87"')
      await expect(card.locator('pre')).toContainText('"slug": "probe87"')
      await expect(approveButton).toBeEnabled()
      const approvalEchoesBefore = await approvalEchoCount()
      await approveButton.click()
      await expect.poll(async () => card.count(), { timeout: 30_000, intervals: [250] }).toBe(0)
      await expect
        .poll(async () => (await approvalEchoCount()) - approvalEchoesBefore, {
          timeout: 60_000,
          intervals: [250],
        })
        .toBe(1)
      await waitIdle(page)
      await expect(kodamaComposer).toBeEnabled()
      await expect
        .poll(async () => probeSidebarButton.count(), { timeout: 60_000, intervals: [250] })
        .toBe(1)
      await expect(probeSidebarButton).toContainText('稼働中')
      await expect(kodamaSidebarButton).toContainText('メイン')
      await openConversation(probeSidebarButton)
      await expect(page.getByRole('main', { name: 'Probe87 との会話' })).toBeVisible()
      await expect(probeComposer).toBeEnabled()
      await expect
        .poll(async () => probeSidebarButton.first().getAttribute('aria-current'), {
          timeout: 30_000,
          intervals: [250],
        })
        .toBe('true')
      const innerPillsBefore = await userPillCount(page, INNER_SLUG)
      await probeComposer.fill(INNER_MESSAGE)
      await probeComposer.press('Enter')
      await expect
        .poll(async () => (await userPillCount(page, INNER_SLUG)) - innerPillsBefore, {
          timeout: 60_000,
          intervals: [250],
        })
        .toBe(1)
      await waitIdle(page)
      await expect(innerCard).toBeVisible({ timeout: 30_000 })
      await expect(innerCard.getByRole('heading', { name: HEADING })).toBeVisible()
      await expect(innerCard.locator('pre')).toContainText('"displayName": "ProbeInner87"')
      await expect(innerCard.locator('pre')).toContainText('"slug": "probeinner87"')
      await expect(innerApproveButton).toBeEnabled()
      await expect(innerDenyButton).toBeEnabled()
      await openDetailsTab()
      await expect
        .poll(
          async () =>
            (await activityTexts()).some(
              (row) => row.includes('承認:') && row.includes('Approval requested for create_agent'),
            ),
          { timeout: 30_000, intervals: [250] },
        )
        .toBe(true)
      await expect(panel.getByText('Approval requested for create_agent').first()).toBeVisible()

      const toolsTab = panel
        .getByRole('tablist', { name: '表示する内容' })
        .getByRole('tab', { name: 'できること' })
      await toolsTab.click()
      await expect(toolsTab).toHaveAttribute('aria-selected', 'true')
      await expect(panel.getByRole('switch', { name: 'タスクの予約・定期実行' })).toBeChecked()
      await panel.getByRole('radio', { name: 'すべて許可する' }).check()
      const badgePillsBefore = await userPillCount(page, 'BADGE87TOKEN')
      await probeComposer.fill('[e2e:schedule60] BADGE87TOKEN scheduled badge probe')
      await probeComposer.press('Enter')
      await expect
        .poll(async () => (await userPillCount(page, 'BADGE87TOKEN')) - badgePillsBefore, {
          timeout: 60_000,
          intervals: [250],
        })
        .toBe(1)
      await waitIdle(page)

      await openConversation(kodamaSidebarButton)
      await expect(page.getByRole('main', { name: 'Kodama との会話' })).toBeVisible()
      await expect
        .poll(async () => kodamaSidebarButton.first().getAttribute('aria-current'), {
          timeout: 30_000,
          intervals: [250],
        })
        .toBe('true')
      await fakeControl({ failNext401: 1, delayMs: 0 })
      let badgeReloaded = false
      const badgePollStartedAt = Date.now()
      await expect
        .poll(
          async () => {
            try {
              const text = await rowText(probeSidebarButton)
              if (text.includes('未読1件')) return 1
              if (!badgeReloaded && Date.now() - badgePollStartedAt > 20_000) {
                badgeReloaded = true
                await page.reload()
                await waitTranscriptLoaded(page)
                await waitIdle(page)
                const afterReload = await rowText(probeSidebarButton)
                return afterReload.includes('未読1件') ? 1 : 0
              }
              return 0
            } catch {
              return 0
            }
          },
          { timeout: 180_000, intervals: [1_000] },
        )
        .toBe(1)
      await expect(page.getByRole('button', { name: /Probe87 未読 1 件/ }).first()).toBeVisible({
        timeout: 30_000,
      })
      expect((await rowText(probeSidebarButton)).includes('未読数不明')).toBe(false)
      await expect
        .poll(async () => (await rowText(kodamaSidebarButton)).includes('未読'), {
          timeout: 60_000,
          intervals: [1_000],
        })
        .toBe(false)
      await expect(kodamaSidebarButton).toContainText('メイン')
      await expect(kodamaSidebarButton).toContainText('Kodama')
      await expect(kodamaSidebarButton).toContainText('稼働中')
      await expect(kodamaComposer).toBeEnabled()

      await openConversation(probeSidebarButton)
      await expect(page.getByRole('main', { name: 'Probe87 との会話' })).toBeVisible()
      await expect(innerCard).toBeVisible({ timeout: 30_000 })
      await openDetailsTab()
      await expect
        .poll(
          async () =>
            (await activityTexts()).some(
              (row) => row.includes('承認:') && row.includes('Approval requested for create_agent'),
            ),
          { timeout: 30_000, intervals: [250] },
        )
        .toBe(true)
      await expect
        .poll(
          async () =>
            (await activityTexts()).some((row) => row.includes('Scheduled execution failed.')),
          { timeout: 60_000, intervals: [500] },
        )
        .toBe(true)
      await openConversation(kodamaSidebarButton)
      await page.reload()
      await waitTranscriptLoaded(page)
      await waitIdle(page)
      await expect(page.getByRole('main', { name: 'Kodama との会話' })).toBeVisible({
        timeout: 30_000,
      })
      await expect
        .poll(async () => (await rowText(probeSidebarButton)).includes('未読1件'), {
          timeout: 60_000,
          intervals: [1_000],
        })
        .toBe(false)
      const afterOpenRow = await rowText(probeSidebarButton)
      test.info().annotations.push({
        type: 'd17-after-open-badge-observed-87',
        description:
          'Probe87 row after open + conversation/activity view + back to Kodama + reload: ' +
          JSON.stringify(afterOpenRow.slice(0, 200)) +
          ' hasUnread1=' +
          String(afterOpenRow.includes('未読1件')) +
          ' (D17 fixed: read-on-open acknowledgement clears the badge)',
      })
      await expect(kodamaSidebarButton).toContainText('メイン')
      await expect(kodamaSidebarButton).toContainText('稼働中')
      await expect(kodamaComposer).toBeEnabled()
      await expect(page.getByText('エージェントに接続できません')).toHaveCount(0)
      expect(pageErrors).toEqual([])
      await denyInnerCardIfPresent()
      await expect(innerCard).toHaveCount(0)
      await deleteProbe87()
      await expect(innerRow).toHaveCount(0)
      await closeSettings()
      await expect
        .poll(async () => probeSidebarButton.count(), { timeout: 60_000, intervals: [250] })
        .toBe(0)
      await expect(kodamaSidebarButton).toContainText('メイン')
      await expect(memorySidebarButton).toContainText('Memory agent')
    } finally {
      await fakeControl({ delayMs: 0, chunkDelayMs: 0, failNext401: 0 }).catch(() => {})
      try {
        await denyInnerCardIfPresent()
      } catch {}
      try {
        await deleteProbe87()
      } catch {
        deleted = false
      }
      try {
        await closeSettings()
      } catch {}
      await fakeControl({ delayMs: 0 }).catch(() => {})
    }
    expect(deleted).toBe(true)
    await expect(innerCard).toHaveCount(0)
    await expect(card).toHaveCount(0)
  })
})
