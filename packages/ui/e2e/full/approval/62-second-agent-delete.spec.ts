// Round-1 plan scenario 08 (approval card) is superseded by this fake-create scenario.

/**
 * Second-agent delete: 7-day wording, 削除待ち row, deleting detail (§8.1).
 * ProbeSixtyTwo is created via the fake-create approve flow; its delete
 * confirm (exact 7-day body) is cancelled once (still 稼働中, focus back on
 * the 削除 trigger), reopened, then confirmed. The row polls to 削除待ち with
 * a '{日時} に削除' purge stamp and no action buttons, Kodama 削除 is absent
 * again while probe62 is deleting (absence-only, §12 S14), and the deleting
 * detail shows only the 削除予定です callout plus its purge explanation with
 * no lifecycle buttons (emptiness beyond that is not asserted; §12 S15 is
 * suspect background). Generator probe observed every string verbatim.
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
const SLUG = 'probe62'
const DISPLAY_NAME = 'ProbeSixtyTwo'
const MESSAGE = '[e2e:create] ProbeSixtyTwo | probe62'
const HEADING = 'create_agent の実行に承認が必要です'
const DELETE_HEADING = DISPLAY_NAME + ' を削除しますか？'
const DELETE_BODY = '実行中の処理をすべて止め、7日後に設定・記憶・履歴・ファイルを削除します。'
const PURGE_EXPLANATION = '以降の定期処理で、設定・記憶・履歴・ファイルを削除します。'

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

  test('Second-agent delete: 7-day wording, 削除待ち row, deleting detail', async () => {
    test.setTimeout(600_000)
    const composer = page.getByRole('textbox', { name: 'Kodamaにメッセージ', exact: true })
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
    // The hidden delete alertdialog reuses the trigger name, so the row
    // trigger is the first 削除 match in DOM order.
    const deleteTrigger = probeRow.getByRole('button', { name: '削除', exact: true }).first()
    const deleteDialog = page.getByRole('alertdialog').filter({ hasText: DELETE_HEADING })
    const deleteToast = settingsDialog.getByText(DISPLAY_NAME + ' は削除予定です').first()
    const probeLink = probeRow.getByRole('link', { name: DISPLAY_NAME, exact: true })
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
    const approvalEchoCount = async (): Promise<number> =>
      ((await transcript.textContent()) ?? '').split(
        'fake-answer[[Event source=approval (create_agent)]',
      ).length - 1
    const activeElementText = async (): Promise<string> =>
      page.evaluate(() => {
        const el = document.activeElement
        return el instanceof HTMLElement ? (el.textContent ?? '').trim() : ''
      })
    // Poll until the row shows 削除待ち with its '{日時} に削除' purge stamp.
    const expectDeletingRow = async (): Promise<void> => {
      await expect
        .poll(
          async () => {
            const text = ((await probeRow.textContent().catch(() => '')) ?? '').trim()
            return text.includes('削除待ち') && /\d{4}-\d{2}-\d{2} \d{2}:\d{2} に削除/.test(text)
              ? text
              : ''
          },
          { timeout: 60_000, intervals: [250] },
        )
        .not.toBe('')
    }
    // Cleanup deletes probe62 if it still exists active/archived/paused —
    // never Kodama. Success is a 削除待ち row or the row being gone.
    const deleteProbe62 = async (): Promise<void> => {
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
      await deleteTrigger.click()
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
      // 1. Fresh seeded stack + fake-create. Create probe62 via approve. 設定 > probe62 削除: read alertdialog, cancel once (assert 稼働中, focus back on trigger), reopen, confirm 削除.
      await composer.fill(MESSAGE)
      await composer.press('Enter')
      // Poll the pill before waitIdle so a not-yet-visible run cannot false-idle.
      await expect
        .poll(async () => userPillCount(page, SLUG), { timeout: 30_000, intervals: [250] })
        .toBe(1)
      await waitIdle(page)
      expect(await userPillCount(page, SLUG)).toBe(1)
      await expect(card).toBeVisible({ timeout: 30_000 })
      await expect(card.getByRole('heading', { name: HEADING })).toBeVisible()
      await expect(card.locator('pre')).toContainText('"displayName": "ProbeSixtyTwo"')
      await expect(card.locator('pre')).toContainText('"slug": "probe62"')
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
      await expect(composer).toBeEnabled()
      await expect
        .poll(async () => probeSidebarButton.count(), { timeout: 60_000, intervals: [250] })
        .toBe(1)
      await openAgentsSection()
      await expect.poll(async () => probeRow.count(), { timeout: 60_000, intervals: [250] }).toBe(1)
      await expect(probeStatusCell).toHaveText('稼働中')
      await expect(deleteTrigger).toBeVisible()
      // Cancel once: the confirm body is exact, the agent stays 稼働中, and
      // focus returns to the 削除 trigger.
      await deleteTrigger.click()
      await expect(deleteDialog).toBeVisible()
      await expect(deleteDialog.getByRole('heading', { name: DELETE_HEADING })).toBeVisible()
      await expect(deleteDialog).toContainText(DELETE_BODY)
      await deleteDialog.getByRole('button', { name: 'キャンセル', exact: true }).click()
      await expect(deleteDialog).toBeHidden()
      await expect(probeStatusCell).toHaveText('稼働中')
      await expect(deleteTrigger).toBeFocused()
      await expect.poll(activeElementText, { timeout: 30_000, intervals: [250] }).toBe('削除')
      // Reopen and confirm for real.
      await deleteTrigger.click()
      await expect(deleteDialog).toBeVisible()
      await expect(deleteDialog).toContainText(DELETE_BODY)
      await deleteDialog.getByRole('button', { name: '削除', exact: true }).click()
      await expect(deleteToast).toBeVisible()
      await expectDeletingRow()
      deleted = true
      await expect(probeStatusCell).toContainText('削除待ち')
      await expect(probeRow.getByRole('button')).toHaveCount(0)
      // Kodama 削除 absent again while probe62 is deleting (absence-only).
      await expect(kodamaStatusCell).toHaveText('稼働中')
      await expect(kodamaRow.getByRole('button', { name: '削除', exact: true })).toHaveCount(0)

      // 2. Poll table; open probe62 detail link; check sidebar and Kodama actions.
      await expect(probeLink).toBeVisible()
      await probeLink.click()
      await expect(
        settingsDialog.getByRole('heading', { name: DISPLAY_NAME, exact: true }),
      ).toBeVisible()
      await expect(settingsDialog.getByText('削除待ち', { exact: true }).first()).toBeVisible()
      await expect(settingsDialog.getByText('削除予定です', { exact: true }).first()).toBeVisible()
      await expect
        .poll(
          async () => {
            const text = (await settingsDialog.textContent().catch(() => '')) ?? ''
            return text.includes(PURGE_EXPLANATION) && /\d{4}-\d{2}-\d{2} \d{2}:\d{2} /.test(text)
              ? text
              : ''
          },
          { timeout: 30_000, intervals: [250] },
        )
        .not.toBe('')
      await expect(settingsDialog.getByText(PURGE_EXPLANATION).first()).toBeVisible()
      // No lifecycle buttons in the deleting detail. Emptiness beyond the
      // callout + purge explanation is deliberately not asserted (§12 S15).
      for (const word of ['一時停止', 'アーカイブ', '削除', '再開', '復元']) {
        await expect(settingsDialog.getByRole('button', { name: word, exact: true })).toHaveCount(0)
      }
      await settingsDialog.getByRole('button', { name: 'エージェントの一覧へ戻る' }).click()
      await expect(agentsRegion).toBeVisible()
      await expectDeletingRow()
      await expect(kodamaStatusCell).toHaveText('稼働中')
      await expect(kodamaRow.getByRole('button', { name: '削除', exact: true })).toHaveCount(0)
      await page.keyboard.press('Escape')
      await expect(settingsDialog).toBeHidden()
      await expect(kodamaSidebarButton).toContainText('メイン')
      await expect(page.getByText('エージェントに接続できません')).toHaveCount(0)
      expect(pageErrors).toEqual([])
    } finally {
      // Delete probe62 if it still exists (the main flow already confirmed
      // the delete; this only fires on an earlier failure). If creation never
      // got approved, deny any still-pending card instead. Never Kodama.
      try {
        if (!deleted) {
          await deleteProbe62()
        }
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
    // Reached only when the step assertions passed: the confirm poll saw the
    // 削除待ち row (deleted flag set in the main flow, or by finally cleanup).
    expect(deleted).toBe(true)
    await expect(card).toHaveCount(0)
  })
})
