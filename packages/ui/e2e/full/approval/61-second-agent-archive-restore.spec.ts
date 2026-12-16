// Round-1 plan scenario 08 (approval card) is superseded by this fake-create scenario.

/**
 * Second-agent lifecycle: archive/restore + pause/resume on a non-last agent
 * (§8.1/§6). Creating ProbeSixtyOne via the fake-create approve flow makes
 * Kodama row gain 削除 (movesOf: another non-deleting working agent exists);
 * probe61 then cycles アーカイブ (exact confirm body, archived composer
 * refusal, history still readable) -> 復元 (immediate, token echoes in its own
 * transcript) -> 一時停止 (confirm, paused refusal) -> 再開 (immediate), with
 * Kodama untouched throughout. Generator probe observed every toast and
 * status cell verbatim. Cleanup deletes probe61 in finally; Kodama is never
 * deleted or paused. Standalone under playwright.config.ts (KODAMA_E2E_SUITE=full) via
 * e2e/boot.ts.
 *
 * @module
 */
import { expect, test, type Locator, type Page } from '@playwright/test'
import {
  ensureWorkspace,
  fakeControl,
  userPillCount,
  waitIdle,
  waitTranscriptLoaded,
} from '../../boot.ts'

const SEEDED_KEY = 'sk-fake-e2e-key-0123456789'
const SLUG = 'probe61'
const DISPLAY_NAME = 'ProbeSixtyOne'
const MESSAGE = '[e2e:create] ProbeSixtyOne | probe61'
const HEADING = 'create_agent の実行に承認が必要です'
const BEFORE_TOKEN = 'ARCH61BEFORE'
const RESTORE_TOKEN = 'RESTORE61TOKEN'
const ARCHIVE_HEADING = DISPLAY_NAME + ' をアーカイブしますか？'
const ARCHIVE_BODY =
  '実行中の処理を止め、待機中の入力を取り下げます。履歴・記憶・設定は残りますが、エージェントを復元しても、取り下げた入力は元に戻りません。'
const PAUSE_HEADING = DISPLAY_NAME + ' を一時停止しますか？'
const PAUSE_BODY =
  '実行中の処理を止め、待機中の入力を取り下げます。再開しても、取り下げた入力は元に戻りません。'
const DELETE_BODY = '実行中の処理をすべて止め、7日後に設定・記憶・履歴・ファイルを削除します。'
const ARCHIVED_REFUSAL = 'アーカイブ済みのため送信できません'
const PAUSED_REFUSAL = '一時停止中のため送信できません'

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

  test('Second-agent lifecycle: archive/restore + pause/resume on non-last agent', async () => {
    test.setTimeout(600_000)
    const kodamaComposer = page.getByRole('textbox', { name: 'Kodamaにメッセージ', exact: true })
    const probeComposer = page.getByRole('textbox', {
      name: DISPLAY_NAME + 'にメッセージ',
      exact: true,
    })
    const transcript = page.locator('[data-slot="transcript"]')
    const sidebarNav = page.getByRole('navigation', { name: 'エージェント' })
    const probeSidebarButton = sidebarNav.getByRole('button').filter({ hasText: DISPLAY_NAME })
    const kodamaSidebarButton = sidebarNav.getByRole('button').filter({ hasText: 'Kodama' })
    // Token-scoped card: only the pending card carrying this scenario's slug counts.
    const card = page.locator('[data-slot="approval-request"]').filter({ hasText: SLUG })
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
    const probeStatusCell = probeRow.getByRole('cell').nth(1)
    const kodamaStatusCell = kodamaRow.getByRole('cell').nth(1)
    // Hidden lifecycle alertdialogs sit inside the row and reuse trigger names,
    // so row triggers are the first matches in DOM order.
    const probePauseTrigger = probeRow
      .getByRole('button', { name: '一時停止', exact: true })
      .first()
    const probeArchiveTrigger = probeRow
      .getByRole('button', { name: 'アーカイブ', exact: true })
      .first()
    const probeRestoreTrigger = probeRow.getByRole('button', { name: '復元', exact: true }).first()
    const probeResumeTrigger = probeRow.getByRole('button', { name: '再開', exact: true }).first()
    const archiveDialog = page.getByRole('alertdialog').filter({ hasText: ARCHIVE_HEADING })
    const pauseDialog = page.getByRole('alertdialog').filter({ hasText: PAUSE_HEADING })
    const deleteDialog = page
      .getByRole('alertdialog')
      .filter({ hasText: '7日後に設定・記憶・履歴・ファイルを削除します' })
    const archiveToast = page.getByText(DISPLAY_NAME + ' をアーカイブしました').first()
    const restoreToast = page.getByText(DISPLAY_NAME + ' を復元しました').first()
    const pauseToast = page.getByText(DISPLAY_NAME + ' を一時停止しました').first()
    const resumeToast = page.getByText(DISPLAY_NAME + ' を再開しました').first()
    const deleteToast = settingsDialog.getByText(DISPLAY_NAME + ' は削除予定です').first()
    const archivedComposer = page.getByRole('textbox', { name: ARCHIVED_REFUSAL, exact: true })
    const pausedComposer = page.getByRole('textbox', { name: PAUSED_REFUSAL, exact: true })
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
      await page.keyboard.press('Escape')
      await expect(settingsDialog).toBeHidden()
    }
    const openProbeConversation = async (): Promise<void> => {
      await probeSidebarButton.first().click()
      await waitTranscriptLoaded(page)
      await waitIdle(page)
    }
    const cellText = async (cell: Locator): Promise<string> =>
      ((await cell.textContent().catch(() => '')) ?? '').trim()
    const expectProbeStatus = async (status: string): Promise<void> => {
      await expect
        .poll(async () => cellText(probeStatusCell), { timeout: 30_000, intervals: [250] })
        .toBe(status)
    }
    const expectKodamaActive = async (): Promise<void> => {
      await expect
        .poll(async () => cellText(kodamaStatusCell), { timeout: 30_000, intervals: [250] })
        .toBe('稼働中')
    }
    const approvalEchoCount = async (): Promise<number> =>
      ((await transcript.textContent()) ?? '').split(
        'fake-answer[[Event source=approval (create_agent)]',
      ).length - 1
    // Cleanup deletes only the probe61 row (active, paused, or archived) —
    // never Kodama. Success is a 削除待ち row or the row being gone.
    const deleteProbe61 = async (): Promise<void> => {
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
      deleted = true
    }

    try {
      // 1. Fresh seeded stack + fake-create. Create probe61 via approve flow (56/57 helper), poll row 稼働中. Check Kodama row actions and probe61 actions.
      await kodamaComposer.fill(MESSAGE)
      await kodamaComposer.press('Enter')
      // Poll the pill before waitIdle so a not-yet-visible run cannot false-idle.
      await expect
        .poll(async () => userPillCount(page, SLUG), { timeout: 30_000, intervals: [250] })
        .toBe(1)
      await waitIdle(page)
      expect(await userPillCount(page, SLUG)).toBe(1)
      await expect(card).toBeVisible({ timeout: 30_000 })
      await expect(card.getByRole('heading', { name: HEADING })).toBeVisible()
      await expect(card.locator('pre')).toContainText('"displayName": "ProbeSixtyOne"')
      await expect(card.locator('pre')).toContainText('"slug": "probe61"')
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
      await expect(kodamaSidebarButton).toContainText('メイン')
      await openAgentsSection()
      await expect.poll(async () => probeRow.count(), { timeout: 60_000, intervals: [250] }).toBe(1)
      await expectProbeStatus('稼働中')
      await expectKodamaActive()
      // Kodama row now HAS 削除 while probe61 is a non-deleting working agent
      // (contrast scenario 32, last-agent absence). Presence only is asserted
      // for the trigger — never click Kodama 削除.
      await expect(
        kodamaRow.getByRole('button', { name: '削除', exact: true }).first(),
      ).toBeVisible()
      await expect(probePauseTrigger).toBeVisible()
      await expect(probeArchiveTrigger).toBeVisible()
      await expect(
        probeRow.getByRole('button', { name: '削除', exact: true }).first(),
      ).toBeVisible()
      await closeSettings()
      // Seed one history item in probe61's own conversation so the archived
      // step below can prove history stays readable.
      await openProbeConversation()
      await expect(probeComposer).toBeEnabled()
      await probeComposer.fill(BEFORE_TOKEN)
      await probeComposer.press('Enter')
      await expect
        .poll(async () => userPillCount(page, BEFORE_TOKEN), {
          // 60s: in full serial runs the preceding overflow file (60) leaves dozens of
          // deny-resume turns draining in the shared Worker; admission can lag.
          timeout: 60_000,
          intervals: [250],
        })
        .toBe(1)
      await waitIdle(page)
      await expect
        .poll(
          async () =>
            ((await transcript.textContent()) ?? '').split('fake-answer[' + BEFORE_TOKEN + ']')
              .length - 1,
          { timeout: 30_000, intervals: [250] },
        )
        .toBe(1)

      // 2. 設定 > probe61 アーカイブ, read body, confirm. Open its conversation. Back in settings click 復元, poll 稼働中, open conversation, send token.
      await openAgentsSection()
      await expectProbeStatus('稼働中')
      await probeArchiveTrigger.click()
      await expect(archiveDialog).toBeVisible()
      await expect(archiveDialog.getByRole('heading', { name: ARCHIVE_HEADING })).toBeVisible()
      await expect(archiveDialog).toContainText(ARCHIVE_BODY)
      await archiveDialog.getByRole('button', { name: 'アーカイブ', exact: true }).click()
      await expect(archiveToast).toBeVisible()
      await expectProbeStatus('アーカイブ')
      await expectKodamaActive()
      await closeSettings()
      await openProbeConversation()
      await expect(archivedComposer).toBeVisible()
      await expect(archivedComposer).toBeDisabled()
      await expect(page.getByText(ARCHIVED_REFUSAL).first()).toBeVisible()
      // History readable while archived: the pre-archive pill/echo remain.
      expect(await userPillCount(page, BEFORE_TOKEN)).toBe(1)
      await expect
        .poll(
          async () =>
            ((await transcript.textContent()) ?? '').split('fake-answer[' + BEFORE_TOKEN + ']')
              .length - 1,
          { timeout: 30_000, intervals: [250] },
        )
        .toBe(1)
      await openAgentsSection()
      await expectProbeStatus('アーカイブ')
      await expect(probeRestoreTrigger).toBeVisible()
      // 復元 is immediate (no confirm): the toast follows the click directly.
      await probeRestoreTrigger.click()
      await expect(restoreToast).toBeVisible()
      await expectProbeStatus('稼働中')
      await expectKodamaActive()
      await closeSettings()
      await openProbeConversation()
      await expect(probeComposer).toBeEnabled()
      await probeComposer.fill(RESTORE_TOKEN)
      await probeComposer.press('Enter')
      // Poll the pill in probe61's transcript before waitIdle (false-idle guard).
      await expect
        .poll(async () => userPillCount(page, RESTORE_TOKEN), {
          timeout: 60_000,
          intervals: [250],
        })
        .toBe(1)
      await waitIdle(page)
      await expect
        .poll(
          async () =>
            ((await transcript.textContent()) ?? '').split('fake-answer[' + RESTORE_TOKEN + ']')
              .length - 1,
          { timeout: 30_000, intervals: [250] },
        )
        .toBe(1)
      expect(await userPillCount(page, BEFORE_TOKEN)).toBe(1)

      // 3. Pause probe61 (confirm) -> refusal '一時停止中のため送信できません'; 再開 (no dialog) -> 稼働中. Cleanup finally: delete probe61, poll 削除待ち.
      await openAgentsSection()
      await expectProbeStatus('稼働中')
      await probePauseTrigger.click()
      await expect(pauseDialog).toBeVisible()
      await expect(pauseDialog.getByRole('heading', { name: PAUSE_HEADING })).toBeVisible()
      await expect(pauseDialog).toContainText(PAUSE_BODY)
      await pauseDialog.getByRole('button', { name: '一時停止', exact: true }).click()
      await expect(pauseToast).toBeVisible()
      await expectProbeStatus('一時停止')
      await expectKodamaActive()
      await closeSettings()
      await openProbeConversation()
      await expect(page.getByText(PAUSED_REFUSAL).first()).toBeVisible()
      await expect(pausedComposer).toBeVisible()
      await expect(pausedComposer).toBeDisabled()
      await openAgentsSection()
      await expectProbeStatus('一時停止')
      await expect(probeResumeTrigger).toBeVisible()
      // 再開 is immediate (no confirm dialog): toast follows the click.
      await probeResumeTrigger.click()
      await expect(resumeToast).toBeVisible()
      await expectProbeStatus('稼働中')
      await expectKodamaActive()
      await closeSettings()
      await openProbeConversation()
      await expect(probeComposer).toBeEnabled()
      await expect(page.getByText('エージェントに接続できません')).toHaveCount(0)
      expect(pageErrors).toEqual([])
    } finally {
      // Delete probe61 whatever state it is in (active/paused/archived);
      // Kodama is never deleted or paused. If creation never got approved,
      // deny any still-pending card instead so nothing leaks serially.
      try {
        await deleteProbe61()
      } catch {
        deleted = false
      }
      try {
        if (await settingsDialog.isVisible().catch(() => false)) {
          await page.keyboard.press('Escape').catch(() => {})
          await expect(settingsDialog)
            .toBeHidden({ timeout: 30_000 })
            .catch(() => {})
        }
        if (
          (await card.count().catch(() => 0)) > 0 &&
          (await denyButton.isEnabled().catch(() => false))
        ) {
          await denyButton.click()
          await expect.poll(async () => card.count(), { timeout: 30_000, intervals: [250] }).toBe(0)
        }
      } catch {
        // Best-effort close/deny only; the original failure stays the signal.
      }
      await fakeControl({ delayMs: 0 }).catch(() => {})
    }
    // Reached only when the step assertions passed: cleanup deleted probe61 (polled 削除待ち or row gone inside deleteProbe61).
    expect(deleted).toBe(true)
    await expect(card).toHaveCount(0)
  })
})
