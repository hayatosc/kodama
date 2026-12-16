// Round-1 plan scenario 08 (approval card) is superseded by this fake-create scenario.

/**
 * Unread badge after peer contact_agent (fake-contact) (§4/§5/§7).
 *
 * Generator probe verified the reachable flow end to end: contact_agent is
 * off by default (switch unchecked, policy select disabled at 許可）, enabling
 * it polls to checked + select enabled; probe64 is created via the
 * fake-create approve flow; '[e2e:contact] probe64 | Please reply
 * PEER64TOKEN' from Kodama completes with exactly one pill, no approval card
 * (policy 許可）, and a tool row summary ending '返信あり'; in probe64 the
 * peer item shows sender Kodama + '· hop 1' with the echo exactly once.
 *
 * Corrected badge semantics (round-3 scenarios 87/88): the badge
 * source is unread *notifications* only, so peer receipt creates no
 * notification for the receiver and hence no badge. In BOTH the plan
 * flow and an opened-probe64-then-second-contact variant, the probe64
 * sidebar row showed the relative time '今' (unread 0) while Kodama
 * was open — neither '未読 1 件' nor '未読数不明' anywhere in the
 * row — which is intended behavior, not a divergence: the
 * receiver-no-badge claim is now asserted by scenario 88
 * (88-peer-contact-no-badge.spec.ts), and the notifications-only
 * badge source on a non-main agent by scenario 87
 * (87-unread-badge-notification.spec.ts, D16/D17 recorded there). The
 * main test therefore records the pre-open badge observation as an
 * annotation after a bounded poll, and the test.fixme below is only a
 * pointer to 87/88. Cleanup restores the contact_agent switch to its
 * observed baseline (off, select disabled; polled) and deletes
 * probe64 (poll 削除待ち）; Kodama is never deleted or paused.
 * Standalone under playwright.config.ts (KODAMA_E2E_SUITE=full) via e2e/boot.ts.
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
const SLUG = 'probe64'
const DISPLAY_NAME = 'ProbeSixtyFour'
const MESSAGE = '[e2e:create] ProbeSixtyFour | probe64'
const HEADING = 'create_agent の実行に承認が必要です'
const TOKEN = 'PEER64TOKEN'
const CONTACT_MESSAGE = '[e2e:contact] probe64 | Please reply PEER64TOKEN'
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

  test('Unread badge after peer contact_agent (fake-contact)', async () => {
    test.setTimeout(600_000)
    const kodamaComposer = page.getByRole('textbox', { name: 'Kodamaにメッセージ', exact: true })
    const probeComposer = page.getByRole('textbox', {
      name: DISPLAY_NAME + 'にメッセージ',
      exact: true,
    })
    const panel = page.getByRole('complementary', { name: 'エージェントの詳細' })
    const toolsTab = panel
      .getByRole('tablist', { name: '表示する内容' })
      .getByRole('tab', { name: 'ツール' })
    const toolsPanel = panel.getByRole('tabpanel', { name: 'ツール' })
    const contactSwitch = toolsPanel.getByRole('switch', { name: 'contact_agent', exact: true })
    const contactSelect = toolsPanel.getByRole('combobox', {
      name: 'contact_agent の方針',
      exact: true,
    })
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
    const rowText = async (button: typeof probeSidebarButton): Promise<string> =>
      (
        (await button
          .first()
          .textContent()
          .catch(() => '')) ?? ''
      ).trim()
    const openToolsTab = async (): Promise<void> => {
      await toolsTab.click()
      await expect(toolsTab).toHaveAttribute('aria-selected', 'true')
      await expect(toolsPanel).toBeVisible()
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
    // Cleanup deletes only the probe64 row — never Kodama. Success is a
    // 削除待ち row or the row being gone.
    const deleteProbe64 = async (): Promise<void> => {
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
      deleted = true
    }

    try {
      // 1. Fresh seeded stack + fake-create + fake-contact. Enable in-test: Kodama ツール tab contact_agent switch ON, poll checked + select enabled (baseline probe: switch off, select disabled). Create probe64 via approve; return to Kodama.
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
      await expect(card.locator('pre')).toContainText('"displayName": "ProbeSixtyFour"')
      await expect(card.locator('pre')).toContainText('"slug": "probe64"')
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

      // 2. Send '[e2e:contact] probe64 | Please reply PEER64TOKEN' from Kodama; poll waitIdle. Inspect probe64 sidebar row while Kodama open; then open probe64.
      const tokenPillsBefore = await userPillCount(page, TOKEN)
      const replyWordsBefore = countInTranscript(await transcriptText(), '返信あり')
      const replySummaryBefore = countInTranscript(
        await transcriptText(),
        '· ProbeSixtyFour · 返信あり',
      )
      await kodamaComposer.fill(CONTACT_MESSAGE)
      await kodamaComposer.press('Enter')
      // Poll the reply delta + pill delta before waitIdle (false-idle guard).
      // Policy 許可： no approval card is expected for contact_agent (§7).
      await expect
        .poll(
          async () =>
            countInTranscript(await transcriptText(), '· ProbeSixtyFour · 返信あり') -
            replySummaryBefore,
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
      // Contact tool row summary ends 返信あり (generator-verified wording).
      await expect(transcript.getByText('· ProbeSixtyFour · 返信あり').first()).toBeVisible()
      expect(
        countInTranscript(await transcriptText(), '返信あり') - replyWordsBefore,
      ).toBeGreaterThanOrEqual(1)
      expect(await userPillCount(page, TOKEN)).toBe(tokenPillsBefore + 1)
      // Badge inspection while Kodama is open, bounded poll: record which
      // badge (if any) the probe64 row genuinely shows. Generator probe
      // observed NEITHER '未読 1 件' NOR '未読数不明' (row showed relative
      // time), so no badge claim is asserted here — see the fixme below.
      let badgeSeen = false
      await expect
        .poll(
          async () => {
            const text = await rowText(probeSidebarButton)
            if (text.includes('未読')) badgeSeen = true
            return text.includes('未読') ? 1 : 0
          },
          { timeout: 10_000, intervals: [250] },
        )
        .toBeGreaterThanOrEqual(1)
        .catch(() => {})
      const observedProbeRow = await rowText(probeSidebarButton)
      test.info().annotations.push({
        type: 'unread-badge-observed-64',
        description:
          'probe64 sidebar row before opening (Kodama open): badgeSeen=' +
          String(badgeSeen) +
          ' row=' +
          JSON.stringify(observedProbeRow.slice(0, 200)) +
          ' (generator probe: relative time only, no 未読 badge; badge claim is fixme below)',
      })
      // Kodama row: no self-badge (main row never renders an unread badge).
      await expect
        .poll(async () => (await rowText(kodamaSidebarButton)).includes('未読'), {
          timeout: 10_000,
          intervals: [250],
        })
        .toBe(false)
      // Open probe64: peer item sender Kodama + '· hop 1' (pinned from the
      // observed deterministic flow) + echo exactly once.
      await probeSidebarButton.first().click()
      await waitTranscriptLoaded(page)
      await waitIdle(page)
      await expect(page.getByRole('main', { name: 'ProbeSixtyFour との会話' })).toBeVisible()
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
      await expect(transcript.getByText(/Please reply PEER64TOKEN/).first()).toBeVisible()
      // After opening, the probe64 row is read: no 未読 badge (§4).
      await expect
        .poll(async () => (await rowText(probeSidebarButton)).includes('未読'), {
          timeout: 30_000,
          intervals: [250],
        })
        .toBe(false)
      await expect(page.getByText('エージェントに接続できません')).toHaveCount(0)
      expect(pageErrors).toEqual([])
    } finally {
      // Restore the contact_agent switch to its observed baseline (off,
      // select disabled; polled inside restoreContactSwitch), then delete
      // probe64 if still present (poll 削除待ち）. Never Kodama.
      try {
        await restoreContactSwitch()
      } catch {
        // Best-effort restore only; the original failure stays the signal.
      }
      try {
        await deleteProbe64()
      } catch {
        deleted = false
      }
      try {
        await closeSettings()
        if (
          (await card.count().catch(() => 0)) > 0 &&
          (await denyButton.isEnabled().catch(() => false))
        ) {
          await denyButton.click()
          await expect.poll(async () => card.count(), { timeout: 30_000, intervals: [250] }).toBe(0)
        }
      } catch {
        // Best-effort close/deny only.
      }
      await fakeControl({ delayMs: 0 }).catch(() => {})
    }
    // Reached only when the step assertions passed: cleanup deleted probe64
    // (polled 削除待ち or row gone inside deleteProbe64).
    expect(deleted).toBe(true)
    await expect(card).toHaveCount(0)
    await expect(contactCard).toHaveCount(0)
  })

  // Pointer (round-3 correction): the round-2 '未読 1 件 after peer
  // contact' expectation was a plan error, not an app bug — peer
  // receipt creates no notification for the receiver, so no badge is
  // intended. Asserted by scenario 88 (88-peer-contact-no-badge.spec.ts);
  // the notifications-only badge source is asserted on a non-main agent
  // by scenario 87 (87-unread-badge-notification.spec.ts, D16/D17
  // recorded there). The observed annotation kept in the main test
  // above (relative time '今', unread 0) is the evidence. This block
  // intentionally carries NO assertions and never passes badge claims.
  test.fixme('Unread badge after peer contact — corrected: see scenarios 87/88 (notifications-only badge source)', async () => {})
})
