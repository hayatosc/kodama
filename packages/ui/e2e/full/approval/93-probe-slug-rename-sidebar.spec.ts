// Round-1 plan scenario 08 (approval card) is superseded by this fake-create scenario.

/**
 * Probe-agent slug rename does not disturb sidebar main/section derivation (§4/§5/§8.1).
 *
 * Generator probe verified the flow end to end on the seeded stack:
 * probe93 is created via the 56/57 approve flow (Kodama in the メイン
 * slot, Probe93 in the エージェント section); renaming only probe93's
 * slug to probe93renamed in 設定 updates its settings-table slug cell
 * (toast 名前とスラッグを変更しました in the settings-dialog 通知
 * region, 33 parity) while Kodama's slug cell stays assistant. After
 * closing settings, Kodama is still the メイン slot (button name starts
 * 'メイン Kodama') and Probe93 is still in the エージェント section
 * with the same displayName; its conversation heading/composer follow
 * the displayName (Probe93 / Probe93にメッセージ), not the slug.
 * Slug is restored to probe93 (same flow, poll table), then probe93 is
 * deleted in finally (poll 削除待ち）: the sidebar エージェント section
 * is empty again and Kodama's row 削除 is absent (absence-only).
 * Kodama itself is NEVER renamed (that would poison main derivation
 * for every later serial file). Standalone under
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
const SLUG = 'probe93'
const RENAMED_SLUG = 'probe93renamed'
const DISPLAY_NAME = 'Probe93'
const MESSAGE = '[e2e:create] Probe93 | probe93'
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

  test('Probe-agent slug rename does not disturb sidebar main/section derivation', async () => {
    test.setTimeout(600_000)
    const kodamaComposer = page.getByRole('textbox', { name: 'Kodamaにメッセージ', exact: true })
    const probeComposer = page.getByRole('textbox', {
      name: DISPLAY_NAME + 'にメッセージ',
      exact: true,
    })
    const transcript = page.locator('[data-slot="transcript"]')
    const sidebarNav = page.getByRole('navigation', { name: 'エージェント' })
    // hasNotText メイン: Kodama's main-row latest-line preview can itself
    // contain the display name (creation echo) — without this exclusion
    // the probe locator could resolve to the main row (87 parity).
    const probeSidebarButton = sidebarNav
      .getByRole('button')
      .filter({ hasText: DISPLAY_NAME })
      .filter({ hasNotText: 'メイン' })
    const kodamaSidebarButton = sidebarNav.getByRole('button').filter({ hasText: 'Kodama' })
    const agentsSectionHeading = sidebarNav.getByRole('heading', {
      name: 'エージェント',
      exact: true,
    })
    // Token-scoped card: only the pending card carrying this slug counts.
    const card = page.locator('[data-slot="approval-request"]').filter({ hasText: SLUG })
    const approveButton = card.getByRole('button', { name: '承認', exact: true })
    const denyButton = card.getByRole('button', { name: '拒否', exact: true })
    const settingsButton = page.getByRole('button', { name: '設定', exact: true })
    const settingsNav = page.getByRole('navigation', { name: '設定の項目' })
    // The settings dialog is identified by the settings nav it contains;
    // hidden alertdialogs may linger in the DOM, so visibility is
    // asserted, not detachment (33/57 parity).
    const settingsDialog = page
      .locator('dialog')
      .filter({ has: page.locator('nav[aria-label="設定の項目"]') })
    const agentsRegion = page.getByRole('region', { name: 'エージェント一覧' })
    const agentsTable = agentsRegion.getByRole('table')
    // Keyed by the original slug substring: matches both probe93 and
    // probe93renamed rows, so the row locator survives the rename.
    const probeRow = agentsTable.getByRole('row').filter({ hasText: SLUG })
    const kodamaRow = agentsTable.getByRole('row').filter({ hasText: 'assistant' })
    const nameBox = settingsDialog.getByRole('textbox', { name: '名前', exact: true })
    const slugBox = settingsDialog.getByRole('textbox', { name: 'スラッグ', exact: true })
    const changeButton = settingsDialog.getByRole('button', { name: '変更', exact: true })
    const backButton = settingsDialog.getByRole('button', {
      name: 'エージェントの一覧へ戻る',
      exact: true,
    })
    // Toasts inside settings are scoped to the dialog 通知 region (33 parity).
    const dialogNotifications = settingsDialog.getByRole('region', { name: '通知' })
    const deleteDialog = page
      .getByRole('alertdialog')
      .filter({ hasText: '7日後に設定・記憶・履歴・ファイルを削除します' })
    const deleteToast = settingsDialog.getByText(DISPLAY_NAME + ' は削除予定です').first()
    let deleted = false

    const countInTranscript = (text: string, needle: string): number =>
      text.split(needle).length - 1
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
    const openConversation = async (button: typeof probeSidebarButton): Promise<void> => {
      await button.first().click()
      await waitTranscriptLoaded(page)
      await waitIdle(page)
    }
    // Open probe93's detail from wherever settings currently is (33 parity).
    const openProbeDetail = async (): Promise<void> => {
      if (!(await settingsDialog.isVisible().catch(() => false))) {
        await settingsButton.click()
        await expect(settingsDialog).toBeVisible({ timeout: 30_000 })
      }
      await settingsNav.getByRole('button', { name: 'エージェント', exact: true }).click()
      // If the agents list is showing, reopen probe93's detail by link (33 parity).
      if (await agentsRegion.isVisible().catch(() => false)) {
        await agentsRegion.getByRole('link', { name: DISPLAY_NAME, exact: true }).first().click()
      }
      await expect(slugBox).toBeVisible({ timeout: 30_000 })
      await expect(nameBox).toHaveValue(DISPLAY_NAME)
      await expect(
        settingsDialog.getByRole('heading', { name: DISPLAY_NAME, exact: true }),
      ).toBeVisible()
    }
    // Rename probe93's slug (fill selects-all + types), poll 変更 enabled,
    // click, assert the scoped toast (.first(): a previous success toast
    // may still be within its window), then poll the table slug cell.
    // For bySlug=probe93 the poll also requires the renamed value gone.
    const renameProbeSlug = async (bySlug: string): Promise<void> => {
      await openProbeDetail()
      await slugBox.fill(bySlug)
      await expect(changeButton).toBeEnabled({ timeout: 30_000 })
      await changeButton.click()
      await expect(
        dialogNotifications.getByText('名前とスラッグを変更しました').first(),
      ).toBeVisible({ timeout: 30_000 })
      await expect(slugBox).toHaveValue(bySlug)
      await expect(changeButton).toBeDisabled()
      await backButton.click()
      await expect(agentsRegion).toBeVisible({ timeout: 30_000 })
      await expect
        .poll(
          async () => {
            const text = (
              (await probeRow
                .getByRole('cell')
                .nth(0)
                .textContent()
                .catch(() => '')) ?? ''
            ).trim()
            if (!text.includes(bySlug)) return ''
            if (bySlug === SLUG && text.includes(RENAMED_SLUG)) return ''
            return text
          },
          { timeout: 60_000, intervals: [250] },
        )
        .not.toBe('')
      // Kodama's slug cell is untouched by a probe rename.
      await expect(kodamaRow.getByRole('cell').nth(0)).toContainText('assistant')
    }
    // Idempotent restore used by finally: rename back only if needed.
    const ensureSlugRestored = async (): Promise<void> => {
      await openProbeDetail()
      const current = await slugBox.inputValue().catch(() => '')
      if (current !== SLUG) {
        await renameProbeSlug(SLUG)
        return
      }
      if (await backButton.isVisible().catch(() => false)) {
        await backButton.click()
      }
      await expect(agentsRegion).toBeVisible({ timeout: 30_000 })
    }
    // Cleanup deletes only the probe93 row — never Kodama. Success is a
    // 削除待ち row (or the row gone); Kodama (then the only non-deleting
    // working agent) must show no 削除 button again (absence-only, 57 parity).
    const deleteProbe93 = async (): Promise<void> => {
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
      // The hidden delete alertdialog reuses the trigger name, so the row
      // trigger is the first 削除 match in DOM order (57 parity).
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
      // 1. Fresh seeded full-suite stack + fake-create (existing). Create probe93 via approve (56/57 helper) with slug probe93; poll sidebar: Kodama in the メイン slot, probe93 in the エージェント section (SPEC section 4). Open 設定 > エージェント > probe93 detail, replace the スラッグ textbox value with 'probe93renamed' (select-all + type), poll 変更 enabled, click 変更; poll the settings table slug cell and the scoped settings toast (33 parity: 名前とスラッグを変更しました pattern - poll quickly, toasts are transient).
      const slugPillsBefore = await userPillCount(page, SLUG)
      await kodamaComposer.fill(MESSAGE)
      await kodamaComposer.press('Enter')
      // Poll the pill delta before waitIdle so a not-yet-visible run cannot false-idle.
      await expect
        .poll(async () => (await userPillCount(page, SLUG)) - slugPillsBefore, {
          timeout: 60_000,
          intervals: [250],
        })
        .toBe(1)
      await waitIdle(page)
      await expect(card).toBeVisible({ timeout: 30_000 })
      await expect(card.getByRole('heading', { name: HEADING })).toBeVisible()
      await expect(card.locator('pre')).toContainText('"displayName": "Probe93"')
      await expect(card.locator('pre')).toContainText('"slug": "probe93"')
      await expect(approveButton).toBeEnabled()
      // Baseline-delta: earlier serial files leave approval echoes behind.
      const approvalEchoesBefore = countInTranscript(
        (await transcript.textContent().catch(() => '')) ?? '',
        'fake-answer[[Event source=approval (create_agent)]',
      )
      await approveButton.click()
      await expect.poll(async () => card.count(), { timeout: 30_000, intervals: [250] }).toBe(0)
      await expect
        .poll(
          async () =>
            countInTranscript(
              (await transcript.textContent().catch(() => '')) ?? '',
              'fake-answer[[Event source=approval (create_agent)]',
            ) - approvalEchoesBefore,
          { timeout: 60_000, intervals: [250] },
        )
        .toBe(1)
      await waitIdle(page)
      await expect(kodamaComposer).toBeEnabled()
      await expect
        .poll(async () => probeSidebarButton.count(), { timeout: 60_000, intervals: [250] })
        .toBe(1)
      await expect(probeSidebarButton).toContainText('稼働中')
      await expect(kodamaSidebarButton).toContainText('メイン')
      await expect(agentsSectionHeading).toBeVisible()
      await expect(page.getByRole('button', { name: /^メイン Kodama/ }).first()).toBeVisible()
      // Rename only probe93's slug; Kodama's slug stays assistant (asserted
      // inside renameProbeSlug at the table poll).
      await renameProbeSlug(RENAMED_SLUG)

      // 2. Close 設定 (Esc). Re-read the sidebar and open probe93's conversation; then reopen 設定 agents table. Restore the slug to probe93 (same detail flow, poll table), then delete probe93 (poll 削除待ち) so the serial stack ends clean.
      await closeSettings()
      // Main derivation unchanged: Kodama remains the メイン slot button
      // (name starts 'メイン Kodama'); Probe93 remains in the エージェント
      // section (slug is not a section key), same displayName.
      await expect(page.getByRole('button', { name: /^メイン Kodama/ }).first()).toBeVisible()
      await expect(kodamaSidebarButton).toContainText('メイン')
      await expect(kodamaSidebarButton).toContainText('Kodama')
      await expect(agentsSectionHeading).toBeVisible()
      await expect
        .poll(async () => probeSidebarButton.count(), { timeout: 60_000, intervals: [250] })
        .toBe(1)
      await expect(probeSidebarButton).toContainText(DISPLAY_NAME)
      await expect(probeSidebarButton).toContainText('稼働中')
      // Conversation heading/composer follow displayName, not the slug.
      await openConversation(probeSidebarButton)
      await expect(page.getByRole('main', { name: 'Probe93 との会話' })).toBeVisible()
      await expect(
        page.getByRole('heading', { name: DISPLAY_NAME, exact: true }).first(),
      ).toBeVisible()
      await expect(probeComposer).toBeEnabled()
      await expect
        .poll(async () => probeSidebarButton.first().getAttribute('aria-current'), {
          timeout: 30_000,
          intervals: [250],
        })
        .toBe('true')
      // Restore the slug to probe93 (same flow, table poll inside the helper).
      await renameProbeSlug(SLUG)
      await expect(page.getByText('エージェントに接続できません')).toHaveCount(0)
      expect(pageErrors).toEqual([])
      // Deletion happens in finally (poll 削除待ち） so the serial stack
      // ends clean even when an assertion above failed.
    } finally {
      // Best-effort cleanup so the original failure stays the signal:
      // restore probe93's slug if still renamed, then delete probe93.
      // Never Kodama, never rename Kodama or its slug.
      try {
        await ensureSlugRestored()
      } catch {
        // Best-effort restore only.
      }
      try {
        await deleteProbe93()
      } catch {
        deleted = false
      }
      try {
        if ((await card.count().catch(() => 0)) > 0) {
          await closeSettings()
          await denyButton.click()
          await expect.poll(async () => card.count(), { timeout: 30_000, intervals: [250] }).toBe(0)
        }
        await closeSettings()
      } catch {
        // Best-effort deny/close only.
      }
      await fakeControl({ delayMs: 0 }).catch(() => {})
    }
    // Reached only when the step assertions passed: cleanup deleted
    // probe93 (polled 削除待ち inside deleteProbe93).
    expect(deleted).toBe(true)
    // Sidebar エージェント section empty again; Kodama 削除 absent (absence-only).
    await expect
      .poll(async () => probeSidebarButton.count(), { timeout: 60_000, intervals: [250] })
      .toBe(0)
    await expect(agentsSectionHeading).toHaveCount(0)
    await expect(page.getByRole('button', { name: /^メイン Kodama/ }).first()).toBeVisible()
    await expect(kodamaSidebarButton).toContainText('メイン')
    await expect(card).toHaveCount(0)
  })
})
