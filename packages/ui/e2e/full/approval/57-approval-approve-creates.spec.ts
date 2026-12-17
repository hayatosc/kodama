// Round-1 plan scenario 08 (approval card) is superseded by this fake-create scenario.

/**
 * Approval approve creates the agent exactly once (§5/§9).
 *
 * Fixture history: the first generator pass left this as test.fixme() because the
 * fake provider only emitted create_agent at step 0, so the approved resume fell
 * through to text and no agent was created. The fake now detects the approved
 * resume (last user text carrying 'Operator approved deferred tool call' plus the
 * exact-arguments JSON) and re-emits create_agent once; continuation steps are
 * counted after the last user item only, so serial runs stay correct. Verified
 * in-session: approve -> card disappears -> sidebar gains ProbeFiftySeven 稼働中.
 * Echo counts below are baseline-delta (earlier serial files leave approval echoes
 * in the shared transcript). Standalone under playwright.config.ts (KODAMA_E2E_SUITE=full) via
 * e2e/boot.ts.
 *
 * @module
 */
import { expect, test, type Page } from '@playwright/test'
import {
  ensureWorkspace,
  fakeControl,
  fakeState,
  userPillCount,
  waitIdle,
  waitTranscriptLoaded,
} from '../../boot.ts'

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
    const probeSidebarButton = sidebarNav.getByRole('button').filter({ hasText: DISPLAY_NAME })
    const kodamaSidebarButton = sidebarNav.getByRole('button').filter({ hasText: 'Kodama' })
    // Token-scoped card: only the pending card carrying this scenario's slug counts.
    const card = page.locator('[data-slot="approval-request"]').filter({ hasText: SLUG })
    const cardHeading = card.getByRole('heading', { name: HEADING })
    const denyButton = card.getByRole('button', { name: '拒否', exact: true })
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

    const openAgentsSection = async (): Promise<void> => {
      if (!(await settingsDialog.isVisible().catch(() => false))) {
        await settingsButton.click()
        await expect(settingsDialog).toBeVisible()
      }
      await settingsNav.getByRole('button', { name: 'エージェント', exact: true }).click()
      await expect(agentsRegion).toBeVisible()
      await expect(agentsTable).toBeVisible()
    }
    // Cleanup deletes only the probe57 row — never Kodama (scoped inside probeRow).
    const deleteProbeAgent = async (): Promise<void> => {
      await openAgentsSection()
      await expect(probeRow).toBeVisible()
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
      // 1. Fresh seeded stack + fake-create. Send '[e2e:create] ProbeFiftySeven | probe57', waitIdle, assert card per 56. Click 承認 inside [data-slot=approval-request].
      await composer.fill(MESSAGE)
      await composer.press('Enter')
      // Poll the pill before waitIdle: right after send the run may not be visible
      // yet, so waitIdle alone could return on a false idle.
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
      const approvalEchoesBefore =
        ((await transcript.textContent()) ?? '').split(
          'fake-answer[[Event source=approval (create_agent)]',
        ).length - 1
      await card.getByRole('radio', { name: /^ウェブのみ/ }).check()
      await approveButton.click()
      // Pending card disappears (pending-only feed); solved-state rendering is
      // SPEC §12 S8 suspect, so disappearance only is asserted.
      await expect.poll(async () => card.count(), { timeout: 30_000, intervals: [250] }).toBe(0)
      // Poll the resume echo before waitIdle so a not-yet-restarted run cannot
      // false-idle (the same echo is re-checked exactly-once in step 2).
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
      // Success has no toast (§5): the already-approved toast here is a failure.
      await expect(page.getByText('すでに承認されています')).toHaveCount(0)

      // 2. Poll sidebar, settings table, fakeState (no fixed sleeps).
      await expect
        .poll(async () => probeSidebarButton.count(), { timeout: 60_000, intervals: [250] })
        .toBe(1)
      await expect(probeSidebarButton).toContainText('稼働中')
      await expect(kodamaSidebarButton).toContainText('メイン')
      await openAgentsSection()
      await expect.poll(async () => probeRow.count(), { timeout: 60_000, intervals: [250] }).toBe(1)
      await expect(probeRow.getByRole('cell').nth(1)).toHaveText('稼働中')
      await expect
        .poll(
          async () =>
            (
              (await probeRow
                .getByRole('cell')
                .nth(2)
                .textContent()
                .catch(() => '')) ?? ''
            ).trim(),
          { timeout: 60_000, intervals: [250] },
        )
        .toBe('1 / 1')
      await page.keyboard.press('Escape')
      await expect(settingsDialog).toBeHidden()
      // Resume turn completes exactly once in Kodama's transcript.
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
      // Signed approval retry runs once with the exact approved arguments.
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
      // 詳細 tab アクティビティ approval-source row (generator-verified wording).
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

      // 3. Cleanup finally: 設定 > probe57 row 削除, confirm, poll 削除待ち. Never delete Kodama.
      await deleteProbeAgent()
    } finally {
      // Best-effort cleanup so the original failure stays the signal: delete the
      // probe agent if it was created and the main flow did not already delete
      // it; otherwise deny a still-pending card so nothing leaks serially.
      try {
        if (!deleted) {
          await openAgentsSection()
          if ((await probeRow.count().catch(() => 0)) > 0) {
            await deleteProbeAgent()
          }
        }
      } catch {
        // Best-effort delete only.
      }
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
      } catch {
        // Best-effort deny only.
      }
      await fakeControl({ delayMs: 0 }).catch(() => {})
    }
    // Reached only when the step assertions passed: cleanup must have deleted
    // the probe agent (polled 削除待ち inside deleteProbeAgent).
    expect(deleted).toBe(true)
  })
})
