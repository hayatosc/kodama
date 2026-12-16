// Round-1 plan scenario 08 (approval card) is superseded by this fake-create scenario.

/**
 * Unread badge from an approval notification on a non-main agent (§4/§5/§7/§10).
 *
 * Generator probe verified the flow end to end on the seeded stack:
 * probe87 is created via the 56/57 approve flow; '[e2e:create]
 * ProbeInner87 | probeinner87' sent inside probe87 leaves a pending
 * approval card there and an アクティビティ row '承認: Approval requested
 * for create_agent' in probe87's detail panel. Back in Kodama, probe87's
 * sidebar section row then shows the accessible name 'Probe87 未読 1 件
 * 稼働中: …' (badge = unread notifications only). D16/D17 FIXED: the main
 * slot renders the same unread branch, and opening an agent acknowledges
 * its notifications (exact-seq read RPC), so Kodama's open main row shows
 * no badge and probe87's badge clears after it is opened. Cleanup denies the
 * pending ProbeInner87 card, deletes probe87 (poll 削除待ち）, and
 * verifies Kodama untouched. Standalone under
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
    // hasNotText メイン: Kodama's main-row latest-line preview can itself contain the
    // display name (creation echo), and hasText is case-insensitive — without this
    // exclusion .first() can resolve to the main row instead of the probe section row.
    const probeSidebarButton = sidebarNav
      .getByRole('button')
      .filter({ hasText: DISPLAY_NAME })
      .filter({ hasNotText: 'メイン' })
    const kodamaSidebarButton = sidebarNav.getByRole('button').filter({ hasText: 'Kodama' })
    const memorySidebarButton = sidebarNav.getByRole('button').filter({ hasText: 'Memory agent' })
    // Token-scoped cards: only the pending card carrying this scenario's slug counts.
    const card = page.locator('[data-slot="approval-request"]').filter({ hasText: SLUG })
    const innerCard = page.locator('[data-slot="approval-request"]').filter({ hasText: INNER_SLUG })
    const approveButton = card.getByRole('button', { name: '承認', exact: true })
    const innerApproveButton = innerCard.getByRole('button', { name: '承認', exact: true })
    const innerDenyButton = innerCard.getByRole('button', { name: '拒否', exact: true })
    const settingsButton = page.getByRole('button', { name: '設定', exact: true })
    const settingsNav = page.getByRole('navigation', { name: '設定の項目' })
    // The settings dialog is identified by the settings nav it contains; hidden
    // alertdialogs may linger in the DOM, so visibility is asserted, not detachment.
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
    // Sidebar row text with whitespace removed: the sr-only 未読 segment
    // renders as '未読1件' in textContent (the accessible name carries the
    // spaced '未読 1 件' form and is asserted via getByRole name below).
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
    // Deny the pending ProbeInner87 card in probe87's conversation (the card
    // only renders while probe87 is open), so no inner agent is ever created.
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
    // Cleanup deletes only the probe87 row — never Kodama. Success is a
    // 削除待ち row or the row being gone; Kodama (then the only
    // non-deleting working agent) must show no 削除 button again.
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
      // The hidden delete alertdialog reuses the trigger name, so the row trigger
      // is the first 削除 match in DOM order.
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
      // 1. Fresh seeded full-suite stack + fake-create (existing). Create probe87 via the 56/57 approve flow from Kodama (poll sidebar エージェント section row 'Probe87 ... 稼働中'). Switch to probe87 and send '[e2e:create] ProbeInner87 | probeinner87'; poll its approval card and waitIdle in probe87 (the deferred create records a source=approval notification for probe87: docs/agents.md Tool approvals, permissions views).
      const slugPillsBefore = await userPillCount(page, SLUG)
      await kodamaComposer.fill(MESSAGE)
      await kodamaComposer.press('Enter')
      // Poll the pill delta before waitIdle so a not-yet-visible run cannot false-idle.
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
      // Baseline-delta: earlier serial files leave approval echoes behind.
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
      // Switch to probe87 and send the inner create.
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
      // Poll the pill delta before waitIdle (false-idle guard).
      await expect
        .poll(async () => (await userPillCount(page, INNER_SLUG)) - innerPillsBefore, {
          // 60s: pill admission lagged >30s under load in the serial run (cf. 61 fix).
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
      // Probe87 detail アクティビティ shows the approval row (sr-only source
      // word 承認 + 'Approval requested for create_agent', probed verbatim).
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

      // 1.5. Badge source while probe87 is CLOSED: the approval notification above is
      // acknowledged read-on-open (D17 fixed) while probe87 is open, so it cannot badge
      // reliably. Instead create a 60s scheduled reservation on probe87 that will fail
      // via an armed 401 (99 technique transposed) — its notification lands after we
      // switch back to Kodama, while probe87 is closed, so the badge must appear.
      const toolsTab = panel
        .getByRole('tablist', { name: '表示する内容' })
        .getByRole('tab', { name: 'ツール' })
      await toolsTab.click()
      await expect(toolsTab).toHaveAttribute('aria-selected', 'true')
      for (const tool of ['schedule_task', 'cancel_scheduled_task'] as const) {
        const toolSwitch = panel.getByRole('switch', { name: tool, exact: true })
        await expect(toolSwitch).toBeEnabled({ timeout: 30_000 })
        if (!(await toolSwitch.isChecked().catch(() => false))) {
          await toolSwitch.click()
        }
        await expect(toolSwitch).toBeChecked()
        await expect(panel.getByRole('combobox', { name: tool + ' の方針' })).toBeEnabled({
          timeout: 30_000,
        })
        await expect(panel.getByRole('combobox', { name: tool + ' の方針' })).toHaveValue('allow')
      }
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

      // 2. Switch back to Kodama (do not open probe87 again yet). Poll up to 60s for the badge on probe87's sidebar section row (allow one reload: the unread map refreshes with the registry query every 30s, WorkspacePage REGISTRY_REFRESH_MS, and workspace() recounts unread notifications per readable working agent, workspace.remote.ts unreadOnly limit 100).
      await openConversation(kodamaSidebarButton)
      await expect(page.getByRole('main', { name: 'Kodama との会話' })).toBeVisible()
      await expect
        .poll(async () => kodamaSidebarButton.first().getAttribute('aria-current'), {
          timeout: 30_000,
          intervals: [250],
        })
        .toBe('true')
      // Arm the 401 for the scheduled turn (due creation+60s; from here send NOTHING
      // to Kodama — polls/reloads only — so no other provider call consumes it).
      await fakeControl({ failNext401: 1, delayMs: 0 })
      let badgeReloaded = false
      const badgePollStartedAt = Date.now()
      await expect
        .poll(
          async () => {
            try {
              const text = await rowText(probeSidebarButton)
              if (text.includes('未読1件')) return 1
              // One reload inside the poll forces the 30s registry refresh.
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
          // 180s: the reservation fires ~60s after creation, then the badge appears at
          // the next registry recount (≤30s cycle; the in-poll reload forces one sooner).
          { timeout: 180_000, intervals: [1_000] },
        )
        .toBe(1)
      // Badge source asserted via the row accessible name (sr-only segment).
      await expect(page.getByRole('button', { name: /Probe87 未読 1 件/ }).first()).toBeVisible({
        timeout: 30_000,
      })
      expect((await rowText(probeSidebarButton)).includes('未読数不明')).toBe(false)
      // D16+D17 fixed: Kodama is the open agent here, so its notifications were
      // acknowledged on open and the main row (same unread branch as section rows)
      // shows no 未読 segment. Poll through the recount after the read RPC.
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

      // 3. Open probe87, view its conversation and 詳細 > アクティビティ, switch back to Kodama, reload once, and re-read probe87's row. Record the after-open badge state as a test.info annotation. Then cleanup: deny probe87's pending ProbeInner87 card, delete probe87 in 設定 (poll 削除待ち), verify Kodama row has no 削除 button again (SPEC section 8.1/S14 absence-only).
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
      // The closed-window schedule failure also landed in probe87's activity.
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
      // D17 fixed: opening probe87 acknowledged its notifications, so after the
      // recount its row no longer carries the badge (poll through the refresh).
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
      // Cleanup: deny the pending ProbeInner87 card, then delete probe87.
      await denyInnerCardIfPresent()
      await expect(innerCard).toHaveCount(0)
      await deleteProbe87()
      // Settings still open: no ProbeInner87 agent exists (denied).
      await expect(innerRow).toHaveCount(0)
      await closeSettings()
      await expect
        .poll(async () => probeSidebarButton.count(), { timeout: 60_000, intervals: [250] })
        .toBe(0)
      await expect(kodamaSidebarButton).toContainText('メイン')
      await expect(memorySidebarButton).toContainText('Memory agent')
    } finally {
      // Disarm first: a still-armed 401 must never be consumed by cleanup turns
      // (deny resume / delete polls), and must never leak into the next serial file.
      await fakeControl({ delayMs: 0, chunkDelayMs: 0, failNext401: 0 }).catch(() => {})
      // Best-effort cleanup so the original failure stays the signal: deny any
      // pending inner card, delete probe87 if still present (poll 削除待ち）.
      // Never Kodama.
      try {
        await denyInnerCardIfPresent()
      } catch {
        // Best-effort deny only.
      }
      try {
        await deleteProbe87()
      } catch {
        deleted = false
      }
      try {
        await closeSettings()
      } catch {
        // Best-effort close only.
      }
      await fakeControl({ delayMs: 0 }).catch(() => {})
    }
    // Reached only when the step assertions passed: cleanup denied the inner
    // card and deleted probe87 (polled 削除待ち inside deleteProbe87).
    expect(deleted).toBe(true)
    await expect(innerCard).toHaveCount(0)
    await expect(card).toHaveCount(0)
  })
})
