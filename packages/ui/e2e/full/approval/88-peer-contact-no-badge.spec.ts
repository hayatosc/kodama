// Round-1 plan scenario 08 (approval card) is superseded by this fake-create scenario.

/**
 * Peer contact does not badge the receiver (§4/§5/§7) — scenario 64 corrected.
 *
 * Generator probe verified the 64 flow end to end and pinned the
 * corrected semantics: contact_agent is off by default (switch
 * unchecked, policy select disabled at 許可）, enabling it polls to
 * checked + select enabled at 許可 (no approval card for contact);
 * probe88 is created via the fake-create approve flow; '[e2e:contact]
 * probe88 | Please reply PEER88TOKEN' from Kodama completes with
 * exactly one pill and a tool row summary '· Probe88 · 返信あり'. While
 * Kodama is still open, probe88's sidebar section row shows NO 未読
 * segment — relative time '今' instead — because the receiver gets a
 * peer transcript item, not a notification (badge = unread
 * notifications only, see scenario 87). Opened, probe88 shows the
 * peer item 'Kodama · hop 1' with the PEER88TOKEN echo exactly once.
 * Secondary (baseline-delta): Kodama's アクティビティ gains the
 * sender-side contact row '依頼: Contact <id> to agent <id>:
 * succeeded.' (observed verbatim, sr-only source word 依頼）; if that
 * row were absent it would be annotated as a divergence candidate
 * without failing the receiver-no-badge core. Cleanup restores the
 * contact_agent switch to baseline off (polled) and deletes probe88
 * (poll 削除待ち）; Kodama is never deleted or paused. Standalone
 * under playwright.config.ts (KODAMA_E2E_SUITE=full) via e2e/boot.ts.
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
const SLUG = 'probe88'
const DISPLAY_NAME = 'Probe88'
const MESSAGE = '[e2e:create] Probe88 | probe88'
const HEADING = 'create_agent の実行に承認が必要です'
const TOKEN = 'PEER88TOKEN'
const CONTACT_MESSAGE = '[e2e:contact] probe88 | Please reply PEER88TOKEN'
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

  test('Peer contact does not badge the receiver; sender notification lands in Kodama activity (64 corrected)', async () => {
    test.setTimeout(600_000)
    const kodamaComposer = page.getByRole('textbox', { name: 'Kodamaにメッセージ', exact: true })
    const probeComposer = page.getByRole('textbox', {
      name: DISPLAY_NAME + 'にメッセージ',
      exact: true,
    })
    const panel = page.getByRole('complementary', { name: 'エージェントの詳細' })
    const tabs = panel.getByRole('tablist', { name: '表示する内容' })
    const toolsTab = tabs.getByRole('tab', { name: 'ツール' })
    const detailsTab = tabs.getByRole('tab', { name: '詳細' })
    const toolsPanel = panel.getByRole('tabpanel', { name: 'ツール' })
    const contactSwitch = toolsPanel.getByRole('switch', { name: 'contact_agent', exact: true })
    const contactSelect = toolsPanel.getByRole('combobox', {
      name: 'contact_agent の方針',
      exact: true,
    })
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
    // Token-scoped card: only the pending card carrying this scenario's slug counts.
    const card = page.locator('[data-slot="approval-request"]').filter({ hasText: SLUG })
    const contactCard = page
      .locator('[data-slot="approval-request"]')
      .filter({ hasText: 'contact_agent' })
    const approveButton = card.getByRole('button', { name: '承認', exact: true })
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
    const kodamaRow = agentsTable.getByRole('row').filter({ hasText: 'assistant' })
    const deleteDialog = page
      .getByRole('alertdialog')
      .filter({ hasText: '7日後に設定・記憶・履歴・ファイルを削除します' })
    const deleteToast = settingsDialog.getByText(DISPLAY_NAME + ' は削除予定です').first()
    let deleted = false
    // Observed baseline (generator probe): contact_agent switch off, select
    // disabled at 許可. Restore polls back to exactly this state in finally.
    const baselineChecked = false
    const baselineSelectDisabled = true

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
    // Sidebar row text with whitespace removed (accessible-name text).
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
    const openToolsTab = async (): Promise<void> => {
      await toolsTab.click()
      await expect(toolsTab).toHaveAttribute('aria-selected', 'true')
      await expect(toolsPanel).toBeVisible()
    }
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
    // Restore the Kodama contact_agent switch to its observed baseline (off):
    // return to Kodama first (the detail panel follows the open agent), then
    // toggle only if needed and poll the restored state.
    const restoreContactSwitch = async (): Promise<void> => {
      await kodamaSidebarButton.first().click()
      await waitTranscriptLoaded(page)
      await waitIdle(page)
      await openToolsTab()
      const checked = await contactSwitch.isChecked().catch(() => baselineChecked)
      if (checked !== baselineChecked) {
        await contactSwitch.click()
      }
      await expect
        .poll(async () => contactSwitch.isChecked().catch(() => null), {
          timeout: 30_000,
          intervals: [250],
        })
        .toBe(baselineChecked)
      await expect
        .poll(async () => contactSelect.isDisabled().catch(() => null), {
          timeout: 30_000,
          intervals: [250],
        })
        .toBe(baselineSelectDisabled)
    }
    // Cleanup deletes only the probe88 row — never Kodama. Success is a
    // 削除待ち row or the row being gone; Kodama (then the only
    // non-deleting working agent) must show no 削除 button again.
    const deleteProbe88 = async (): Promise<void> => {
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
      // 1. Fresh seeded full-suite stack + fake-create + fake-contact (existing, 64-verified flow). Enable Kodama contact_agent switch (baseline off, poll checked + select enabled at 許可), create probe88 via approve, return to Kodama. Capture Kodama アクティビティ baseline row texts.
      await openToolsTab()
      await expect(contactSwitch).toBeEnabled()
      await expect(contactSwitch).toBeChecked({ checked: baselineChecked })
      await expect(contactSelect).toBeDisabled()
      await expect(contactSelect).toHaveValue('allow')
      await contactSwitch.click()
      await expect(contactSwitch).toBeChecked()
      await expect(contactSelect).toBeEnabled({ timeout: 30_000 })
      await expect(contactSelect).toHaveValue('allow')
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
      await expect(card.locator('pre')).toContainText('"displayName": "Probe88"')
      await expect(card.locator('pre')).toContainText('"slug": "probe88"')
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
      // Return to Kodama (creation/approval already leaves Kodama open).
      await expect(page.getByRole('main', { name: 'Kodama との会話' })).toBeVisible()
      await expect
        .poll(async () => kodamaSidebarButton.first().getAttribute('aria-current'), {
          timeout: 30_000,
          intervals: [250],
        })
        .toBe('true')
      // Kodama アクティビティ baseline, captured after probe88 creation.
      await openDetailsTab()
      const activityBaseline = await activityTexts()

      // 2. From Kodama send '[e2e:contact] probe88 | Please reply PEER88TOKEN'; poll the contact tool row summary ending 返信あり and waitIdle (64-verified). While Kodama is still open, bounded-poll (15s) probe88's sidebar row; then open probe88.
      const tokenPillsBefore = await userPillCount(page, TOKEN)
      const replySummaryBefore = countInTranscript(await transcriptText(), '· Probe88 · 返信あり')
      await kodamaComposer.fill(CONTACT_MESSAGE)
      await kodamaComposer.press('Enter')
      // Poll the reply delta + pill delta before waitIdle (false-idle guard).
      // Policy 許可： no approval card is expected for contact_agent (§7).
      await expect
        .poll(
          async () =>
            countInTranscript(await transcriptText(), '· Probe88 · 返信あり') - replySummaryBefore,
          { timeout: 60_000, intervals: [250] },
        )
        .toBeGreaterThanOrEqual(1)
      await expect
        .poll(async () => (await userPillCount(page, TOKEN)) - tokenPillsBefore, {
          timeout: 30_000,
          intervals: [250],
        })
        .toBe(1)
      await waitIdle(page)
      await expect(contactCard).toHaveCount(0)
      await expect(transcript.getByText('· Probe88 · 返信あり').first()).toBeVisible()
      expect(await userPillCount(page, TOKEN)).toBe(tokenPillsBefore + 1)
      // Corrected 64 expectation (intended behavior): probe88's row shows
      // NO 未読 segment while Kodama is open — bounded 15s poll of the row
      // accessible name/text, relative time instead (receiver gets a peer
      // transcript item, not a notification).
      let unreadSeen88 = false
      await expect
        .poll(
          async () => {
            const text = await rowText(probeSidebarButton)
            if (text.includes('未読')) unreadSeen88 = true
            return text.includes('未読') ? 1 : 0
          },
          { timeout: 15_000, intervals: [250] },
        )
        .toBeGreaterThanOrEqual(1)
        .catch(() => {})
      const observedProbeRow = await rowText(probeSidebarButton)
      expect(unreadSeen88).toBe(false)
      expect(observedProbeRow.includes('未読')).toBe(false)
      // Relative-time segment instead of a badge (observed '今' / 'N分').
      expect(/今|\d+分/.test(observedProbeRow)).toBe(true)
      test.info().annotations.push({
        type: 'receiver-no-badge-observed-88',
        description:
          'probe88 sidebar row before opening (Kodama open): ' +
          JSON.stringify(observedProbeRow.slice(0, 200)) +
          ' (corrected intended behavior: peer receipt creates no notification, hence no 未読 badge; cf. scenario 87 badge-from-notifications)',
      })
      // D16+D17 fixed: Kodama is open, so its notifications were acknowledged on
      // open and the main row (same unread branch as section rows) shows no badge.
      await expect
        .poll(async () => (await rowText(kodamaSidebarButton)).includes('未読'), {
          timeout: 60_000,
          intervals: [1_000],
        })
        .toBe(false)
      await expect(kodamaSidebarButton).toContainText('メイン')
      await expect(kodamaSidebarButton).toContainText('Kodama')
      await expect(kodamaSidebarButton).toContainText('稼働中')
      // Secondary (baseline-delta, poll <=60s): Kodama アクティビティ gains a
      // contact-source row (sr-only source word 依頼）. Summary wording
      // pinned from the observed row; absence annotates a divergence
      // candidate WITHOUT failing the receiver-no-badge core above.
      let contactActivityRow = ''
      await expect
        .poll(
          async () => {
            const current = await activityTexts()
            const fresh = current.filter((row) => !activityBaseline.includes(row))
            const hit =
              fresh.find(
                (row) =>
                  row.includes('依頼:') &&
                  /Contact [0-9a-f-]+ to agent [0-9a-f-]+: succeeded\./.test(row),
              ) ?? ''
            contactActivityRow = hit
            return hit
          },
          { timeout: 60_000, intervals: [1_000] },
        )
        .not.toBe('')
        .catch(() => {})
      test.info().annotations.push({
        type: 'sender-contact-activity-row-88',
        description:
          contactActivityRow === ''
            ? 'No new 依頼: Contact …: succeeded. row in Kodama アクティビティ within 60s after contact (divergence candidate: sender notification missing); receiver-no-badge core assertions above are unaffected. Observed rows: ' +
              JSON.stringify((await activityTexts()).slice(0, 200))
            : 'Kodama activity contact-source row (baseline-delta): ' +
              JSON.stringify(contactActivityRow) +
              ' (pinned wording: 依頼: Contact <id> to agent <id>: succeeded.)',
      })
      if (contactActivityRow !== '') {
        expect(contactActivityRow).toContain('依頼:')
        expect(contactActivityRow).toContain(': succeeded.')
      }
      // Open probe88: peer item sender Kodama + '· hop 1' (64-verified,
      // pinned from the observed deterministic flow) + echo exactly once.
      await openConversation(probeSidebarButton)
      await expect(page.getByRole('main', { name: 'Probe88 との会話' })).toBeVisible()
      await expect(probeComposer).toBeEnabled()
      await expect
        .poll(async () => countInTranscript(await transcriptText(), '· hop 1'), {
          timeout: 60_000,
          intervals: [250],
        })
        .toBe(1)
      await expect(transcript.getByText('· hop 1').first()).toBeVisible()
      expect(await transcriptText()).toContain('Kodama')
      await expect
        .poll(
          async () => countInTranscript(await transcriptText(), 'fake-answer[[Message from agent'),
          { timeout: 60_000, intervals: [250] },
        )
        .toBe(1)
      await expect(transcript.getByText(/Please reply PEER88TOKEN/).first()).toBeVisible()
      await expect(page.getByText('エージェントに接続できません')).toHaveCount(0)
      expect(pageErrors).toEqual([])
    } finally {
      // 3. Cleanup: restore Kodama contact_agent switch to baseline (off, select disabled, polled - 64 technique), delete probe88 (poll 削除待ち), fakeControl reset.
      try {
        await restoreContactSwitch()
      } catch {
        // Best-effort restore only; the original failure stays the signal.
      }
      try {
        await deleteProbe88()
      } catch {
        deleted = false
      }
      try {
        await closeSettings()
        await expect
          .poll(async () => probeSidebarButton.count(), { timeout: 60_000, intervals: [250] })
          .toBe(0)
        await expect(kodamaSidebarButton).toContainText('メイン')
        await expect(memorySidebarButton).toContainText('Memory agent')
      } catch {
        // Best-effort close/verify only; deleteProbe88 already polled 削除待ち.
      }
      await fakeControl({ delayMs: 0 }).catch(() => {})
    }
    // Reached only when the step assertions passed: cleanup deleted probe88
    // (polled 削除待ち or row gone inside deleteProbe88).
    expect(deleted).toBe(true)
    await expect(card).toHaveCount(0)
    await expect(contactCard).toHaveCount(0)
  })
})
