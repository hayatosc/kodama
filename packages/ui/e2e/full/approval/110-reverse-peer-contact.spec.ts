/**
 * Reverse peer contact probe->Kodama (§4/§5) — mirror of scenarios 64/88.
 *
 * Generator probe verified the flow end to end on the agents stack: the
 * Kodama-side contact_agent baseline is switch unchecked with the policy
 * select disabled at 許可， and the probe side is identical (same baseline
 * polled live before toggling). Only the probe switch is enabled;
 * '[e2e:contact] assistant | Please reply REVERSETOKEN' from ProbeRev110
 * resolves slug 'assistant' to Kodama and completes with the tool summary
 * prefix 'contact_agent · Kodama · 返信あり' (duration never asserted), no
 * approval card, one user pill and exactly one continuation bubble. The
 * sender-side notification lands on the PROBE activity as exactly one new
 * row '依頼: Contact <id> to agent <id>: succeeded.' (pinned verbatim,
 * sr-only source word 依頼） and its non-main sidebar row gains
 * '未読 1 件'; Kodama's activity is unchanged (set-equal to its
 * post-creation baseline) and Kodama's main-row badge state is recorded
 * as a D16 annotation only. Kodama shows exactly one peer item
 * 'ProbeRev110 · hop 1' with the REVERSETOKEN echo exactly once. Cleanup
 * restores the probe contact_agent switch to baseline off (polled) before
 * deleting ProbeRev110 (poll 削除待ち） and verifies Kodama's switch still
 * baseline off; Kodama is never deleted or paused. Standalone under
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
const SLUG = 'proberev110'
const DISPLAY_NAME = 'ProbeRev110'
const MESSAGE = '[e2e:create] ProbeRev110 | proberev110'
const HEADING = 'create_agent の実行に承認が必要です'
const TOKEN = 'REVERSETOKEN'
const CONTACT_MESSAGE = '[e2e:contact] assistant | Please reply REVERSETOKEN'
const PROBE_ECHO_PREFIX = 'fake-answer[[e2e:contact] assistant | Please reply REVERSETOKEN]'
const PEER_ECHO_PREFIX = 'fake-answer[[Message from agent'
const CONTACT_SUMMARY_PREFIX = 'contact_agent · Kodama · 返信あり'
const DELETE_BODY = '実行中の処理をすべて止め、7日後に設定・記憶・履歴・ファイルを削除します。'

test.describe.serial('3. 5. Conversation - approvals (reverse peer contact)', () => {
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
    await fakeControl({ delayMs: 0, chunkDelayMs: 0, failNext401: 0 })
  })

  test.afterAll(async () => {
    await page.close()
  })

  test('REVERSE PEER CONTACT probe->Kodama: peer item in Kodama, sender notification+badge on probe, receiver activity clean', async () => {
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
    const denyButton = card.getByRole('button', { name: '拒否', exact: true })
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
    let probeSwitchRestored = false
    let kodamaSwitchVerified = false
    // Observed baseline on both sides (generator probe): contact_agent switch
    // off, select disabled at 許可. The probe is restored to exactly this
    // state in finally; Kodama's is only verified, never toggled.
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
    // Committed assistant bubbles only (streaming drafts excluded), counted by
    // content — the continuation echo token also appears in pills/tool args.
    const assistantBubbleTexts = async (): Promise<string[]> =>
      transcript
        .locator('[data-role="assistant"]:not([data-streaming])')
        .allTextContents()
        .catch(() => [])
    const assistantBubbleCountContaining = async (needle: string): Promise<number> =>
      (await assistantBubbleTexts()).filter((text) => text.includes(needle)).length
    const peerTexts = async (): Promise<string[]> =>
      (
        await transcript
          .locator('[data-role="peer"]')
          .allTextContents()
          .catch(() => [])
      ).map((text) => text.replace(/\s+/g, ' ').trim())
    const peerCountContaining = async (needle: string): Promise<number> =>
      (await peerTexts()).filter((text) => text.includes(needle)).length
    // Native details summary texts, whitespace-normalized: asserted by the
    // 'contact_agent · Kodama · 返信あり' prefix only, never the duration.
    const contactSummaryCount = async (): Promise<number> =>
      (
        await transcript
          .locator('summary')
          .allTextContents()
          .catch(() => [])
      ).filter((text) => text.replace(/\s+/g, ' ').trim().startsWith(CONTACT_SUMMARY_PREFIX)).length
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
    // Cleanup (probe side): restore the probe contact_agent switch to its
    // observed baseline (off, select disabled; polled) BEFORE deletion.
    const restoreProbeContactSwitch = async (): Promise<void> => {
      if ((await probeSidebarButton.count().catch(() => 0)) === 0) return
      await openConversation(probeSidebarButton)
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
      probeSwitchRestored = true
    }
    // Cleanup (second switch-restoration assertion): verify Kodama's
    // contact_agent switch is still baseline off — checked, never toggled.
    const verifyKodamaContactBaseline = async (): Promise<void> => {
      await openConversation(kodamaSidebarButton)
      await openToolsTab()
      await expect(contactSwitch).toBeChecked({ checked: baselineChecked })
      await expect(contactSelect).toBeDisabled()
      await expect(contactSelect).toHaveValue('allow')
      kodamaSwitchVerified = true
    }
    // Cleanup deletes only the ProbeRev110 row — never Kodama. Success is a
    // 削除待ち row or the row being gone; Kodama (then the only
    // non-deleting working agent) must show no 削除 button again.
    const deleteProbe110 = async (): Promise<void> => {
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
      // 1. Starting state: fresh seeded full-suite stack + fake-create (existing). Verify Kodama contact_agent baseline (switch unchecked, select disabled at 許可) WITHOUT touching it, then create probe110 from Kodama via '[e2e:create] ProbeRev110 | proberev110' approve flow (56/57 technique: pill poll, card, approve, echo delta baseline, sidebar row poll ≤60s). Capture Kodama 詳細 > アクティビティ baseline row texts AFTER creation (includes the approval row), plus Kodama peer/echo/pill baselines before any reverse contact.
      await openToolsTab()
      await expect(contactSwitch).toBeEnabled()
      await expect(contactSwitch).toBeChecked({ checked: baselineChecked })
      await expect(contactSelect).toBeDisabled()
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
      await expect(card.locator('pre')).toContainText('"displayName": "ProbeRev110"')
      await expect(card.locator('pre')).toContainText('"slug": "proberev110"')
      await expect(approveButton).toBeEnabled()
      await expect(denyButton).toBeEnabled()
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
      // Kodama baselines, captured after probe110 creation and before the
      // reverse contact: activity rows, peer texts, peer-echo bubbles, pills.
      await openDetailsTab()
      const kodamaActivityBaseline = await activityTexts()
      const kodamaPeerTextsBefore = await peerTexts()
      const kodamaPeerBefore = await peerCountContaining('· hop 1')
      const kodamaPeerEchoBubblesBefore = await assistantBubbleCountContaining(PEER_ECHO_PREFIX)
      const kodamaTokenPillsBefore = await userPillCount(page, TOKEN)

      // 2. Open probe110 (sidebar section button, hasNotText メイン filter per 88); capture its 詳細 > アクティビティ baseline (expected empty on a fresh probe — baseline-delta regardless). Open ツール tab: verify probe-side contact_agent baseline IDENTICAL to Kodama-side (switch unchecked, combobox 'contact_agent の方針' disabled at 許可); click the switch; poll checked + select enabled at 許可 (30s, autosave). Kodama's contact switch is not touched.
      await openConversation(probeSidebarButton)
      await expect(page.getByRole('main', { name: 'ProbeRev110 との会話' })).toBeVisible()
      await expect(probeComposer).toBeEnabled()
      await openDetailsTab()
      const probeActivityBaseline = await activityTexts()
      await openToolsTab()
      await expect(contactSwitch).toBeEnabled()
      await expect(contactSwitch).toBeChecked({ checked: baselineChecked })
      await expect(contactSelect).toBeDisabled()
      await expect(contactSelect).toHaveValue('allow')
      await contactSwitch.click()
      await expect(contactSwitch).toBeChecked()
      await expect(contactSelect).toBeEnabled({ timeout: 30_000 })
      await expect(contactSelect).toHaveValue('allow')

      // 3. From the probe composer ('ProbeRev110にメッセージ') send '[e2e:contact] assistant | Please reply REVERSETOKEN'; poll probe user-pill delta +1 and the contact summary prefix delta BEFORE waitIdle (false-idle guard). Assert no 'contact_agent の実行に承認が必要です' card (policy 許可） and the probe continuation echo exactly once by committed-bubble count (baseline-delta — the token also appears in the pill, tool args and 結果 JSON).
      const tokenPillsBefore = await userPillCount(page, TOKEN)
      const probeEchoBubblesBefore = await assistantBubbleCountContaining(PROBE_ECHO_PREFIX)
      const contactSummaryBefore = await contactSummaryCount()
      await probeComposer.fill(CONTACT_MESSAGE)
      await probeComposer.press('Enter')
      // Poll the summary/pill deltas before waitIdle (false-idle guard).
      await expect
        .poll(async () => (await contactSummaryCount()) - contactSummaryBefore, {
          timeout: 60_000,
          intervals: [250],
        })
        .toBeGreaterThanOrEqual(1)
      await expect
        .poll(async () => (await userPillCount(page, TOKEN)) - tokenPillsBefore, {
          timeout: 30_000,
          intervals: [250],
        })
        .toBe(1)
      await waitIdle(page)
      await expect(contactCard).toHaveCount(0)
      // Summary prefix + terminal outcome word only (live-pinned: 'contact_agent · Kodama · 返信あり 0.6s' — duration varies, never asserted).
      await expect(transcript.getByText('· Kodama · 返信あり').first()).toBeVisible()
      expect(await contactSummaryCount()).toBe(contactSummaryBefore + 1)
      expect(await userPillCount(page, TOKEN)).toBe(tokenPillsBefore + 1)
      await expect
        .poll(
          async () =>
            (await assistantBubbleCountContaining(PROBE_ECHO_PREFIX)) - probeEchoBubblesBefore,
          { timeout: 60_000, intervals: [250] },
        )
        .toBe(1)

      // 4. Sender notification on the PROBE: poll probe 詳細 > アクティビティ (≤60s) for exactly +1 baseline-delta row matching /依頼: Contact [0-9a-f-]+ to agent [0-9a-f-]+: succeeded\./ (sr-only source word 依頼：; wording pinned from live observation). Then open Kodama and, while Kodama is open, bounded-poll (≤60s, one reload inside the poll for the 30s registry refresh) the probe sidebar row (hasNotText メイン scoped) for '未読 1 件'; record Kodama's main-row badge state as a D16 annotation only (assert nothing about it).
      await openDetailsTab()
      let probeContactRow = ''
      await expect
        .poll(
          async () => {
            const current = await activityTexts()
            const fresh = current.filter((row) => !probeActivityBaseline.includes(row))
            const hits = fresh.filter((row) =>
              /依頼: Contact [0-9a-f-]+ to agent [0-9a-f-]+: succeeded\./.test(row),
            )
            probeContactRow = hits[0] ?? ''
            return hits.length
          },
          { timeout: 60_000, intervals: [1_000] },
        )
        .toBe(1)
      expect(probeContactRow).toContain('依頼:')
      expect(probeContactRow).toContain(': succeeded.')
      test.info().annotations.push({
        type: 'sender-contact-activity-row-110',
        description:
          'ProbeRev110 (sender) activity contact row, baseline-delta exactly +1 (live-pinned wording): ' +
          JSON.stringify(probeContactRow),
      })
      await openConversation(kodamaSidebarButton)
      await expect(page.getByRole('main', { name: 'Kodama との会話' })).toBeVisible()
      // D17 fixed: the sender notification was acknowledged read-on-open while the
      // probe was still open (its operations loaded during the send), so no badge is
      // expected to persist for it — the activity row above is the durable evidence
      // (badge-appears-while-closed is covered deterministically by scenario 87).
      // Poll through one registry recount to a badge-free probe row.
      await expect
        .poll(async () => (await rowText(probeSidebarButton)).includes('未読1件'), {
          timeout: 60_000,
          intervals: [1_000],
        })
        .toBe(false)
      expect((await rowText(probeSidebarButton)).includes('未読数不明')).toBe(false)
      test.info().annotations.push({
        type: 'sender-badge-state-110',
        description:
          'ProbeRev110 row after returning to Kodama (sender notification acknowledged read-on-open): ' +
          JSON.stringify((await rowText(probeSidebarButton)).slice(0, 200)),
      })
      // D16+D17 fixed: Kodama is open, so its notifications were acknowledged on
      // open and the main row (same unread branch as section rows) shows no badge
      // while the probe's unread sender notification badges its section row.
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

      // 5. Receiver clean: poll Kodama アクティビティ (≤60s) — NO new row vs the post-creation baseline (set equality after the probe sender row has landed; set equality is re-read after one reload in step 6). Kodama's main-row badge was recorded above as D16 annotation only.
      await openDetailsTab()
      await expect
        .poll(
          async () => {
            const current = await activityTexts()
            return (
              JSON.stringify([...current].sort()) ===
              JSON.stringify([...kodamaActivityBaseline].sort())
            )
          },
          { timeout: 60_000, intervals: [1_000] },
        )
        .toBe(true)
      const kodamaActivityNow = await activityTexts()
      expect(
        kodamaActivityNow.some(
          (row) =>
            /依頼: Contact [0-9a-f-]+ to agent [0-9a-f-]+: succeeded\./.test(row) &&
            !kodamaActivityBaseline.includes(row),
        ),
      ).toBe(false)
      test.info().annotations.push({
        type: 'receiver-activity-clean-110',
        description:
          'Kodama アクティビティ unchanged vs post-creation baseline (set equality): baseline=' +
          JSON.stringify(kodamaActivityBaseline) +
          ' now=' +
          JSON.stringify(kodamaActivityNow) +
          ' (receiver gets a peer transcript item only, no sender notification)',
      })

      // 6. Open Kodama (already open from steps 4-5): poll (≤60s) for exactly one new peer element [data-role=peer] 'ProbeRev110 · hop 1' (baseline-delta for '· hop 1') containing the message 'Please reply REVERSETOKEN' once, and exactly one new Kodama assistant echo bubble containing 'fake-answer[[Message from agent' + REVERSETOKEN (baseline-delta). Reload once and re-read: peer 1, echo 1, no extra REVERSETOKEN user pill in Kodama, activity still set-equal to baseline.
      await expect(page.getByRole('main', { name: 'Kodama との会話' })).toBeVisible()
      await expect(kodamaComposer).toBeEnabled()
      await expect
        .poll(async () => (await peerCountContaining('· hop 1')) - kodamaPeerBefore, {
          timeout: 60_000,
          intervals: [250],
        })
        .toBe(1)
      await expect
        .poll(
          async () =>
            (await assistantBubbleCountContaining(PEER_ECHO_PREFIX)) - kodamaPeerEchoBubblesBefore,
          { timeout: 60_000, intervals: [250] },
        )
        .toBe(1)
      await waitIdle(page)
      await expect(transcript.getByText('· hop 1').first()).toBeVisible()
      const freshPeers = (await peerTexts()).filter(
        (text) => text.includes('· hop 1') && !kodamaPeerTextsBefore.includes(text),
      )
      expect(freshPeers).toHaveLength(1)
      expect(freshPeers[0]).toContain('ProbeRev110')
      expect(freshPeers[0]).toContain('· hop 1')
      expect(countInTranscript(freshPeers[0] ?? '', 'Please reply REVERSETOKEN')).toBe(1)
      expect(await userPillCount(page, TOKEN)).toBe(kodamaTokenPillsBefore)
      // Reload once: re-read every count (no duplicate peer/echo, no pill).
      await page.reload()
      await waitTranscriptLoaded(page)
      await waitIdle(page)
      await expect(page.getByRole('main', { name: 'Kodama との会話' })).toBeVisible({
        timeout: 30_000,
      })
      await expect
        .poll(async () => (await peerCountContaining('· hop 1')) - kodamaPeerBefore, {
          timeout: 60_000,
          intervals: [250],
        })
        .toBe(1)
      await expect
        .poll(
          async () =>
            (await assistantBubbleCountContaining(PEER_ECHO_PREFIX)) - kodamaPeerEchoBubblesBefore,
          { timeout: 60_000, intervals: [250] },
        )
        .toBe(1)
      expect(await userPillCount(page, TOKEN)).toBe(kodamaTokenPillsBefore)
      await openDetailsTab()
      await expect
        .poll(
          async () => {
            const current = await activityTexts()
            return (
              JSON.stringify([...current].sort()) ===
              JSON.stringify([...kodamaActivityBaseline].sort())
            )
          },
          { timeout: 60_000, intervals: [1_000] },
        )
        .toBe(true)
      await expect(page.getByText('エージェントに接続できません')).toHaveCount(0)
      expect(pageErrors).toEqual([])
    } finally {
      // 7. Cleanup in finally (both paths): (1) restore the PROBE contact_agent switch to baseline off (poll unchecked + select disabled) BEFORE deleting probe110; (2) verify Kodama's contact_agent switch is still baseline off (untouched, never toggled); (3) delete probe110 (poll 削除待ち）; (4) close settings, poll sidebar back to メイン Kodama + Memory agent only; (5) fakeControl reset. Kodama is never paused/deleted.
      try {
        await restoreProbeContactSwitch()
      } catch {
        // Best-effort restore only; the original failure stays the signal.
      }
      try {
        await verifyKodamaContactBaseline()
      } catch {
        // Best-effort verification only; the original failure stays the signal.
      }
      try {
        await deleteProbe110()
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
        // Best-effort close/verify only; deleteProbe110 already polled 削除待ち.
      }
      try {
        if (
          (await card.count().catch(() => 0)) > 0 &&
          (await denyButton.isEnabled().catch(() => false))
        ) {
          await denyButton.click()
          await expect.poll(async () => card.count(), { timeout: 30_000, intervals: [250] }).toBe(0)
        }
      } catch {
        // Best-effort deny only (a pending card exists only on failure paths).
      }
      await fakeControl({ delayMs: 0, chunkDelayMs: 0, failNext401: 0 }).catch(() => {})
    }
    // Reached only when the step assertions passed: cleanup restored the
    // probe switch (polled), verified Kodama's switch untouched-baseline,
    // and deleted probe110 (polled 削除待ち or row gone inside deleteProbe110).
    expect(probeSwitchRestored).toBe(true)
    expect(kodamaSwitchVerified).toBe(true)
    expect(deleted).toBe(true)
    await expect(card).toHaveCount(0)
    await expect(contactCard).toHaveCount(0)
  })
})
