// Round-1 plan scenario 08 (approval card) is superseded by this fake-create scenario.

/**
 * Approval disabled while paused, re-enabled after resume (§5/§6/§8.1): a pending
 * create_agent card stays readable while Kodama is paused but shows exactly
 * '承認・拒否するにはエージェントを再開してください。' with 承認/拒否 disabled;
 * after 再開 (immediate, no confirm) the text disappears, the buttons enable,
 * and 拒否 settles per scenario 58 with no probe59 agent. Kodama is always
 * resumed in finally. Standalone under playwright.config.ts (KODAMA_E2E_SUITE=full) via
 * e2e/boot.ts.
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
const SLUG = 'probe59'
const DISPLAY_NAME = 'ProbeFiftyNine'
const MESSAGE = '[e2e:create] ProbeFiftyNine | probe59'
const HEADING = 'create_agent の実行に承認が必要です'
const PAUSED_TEXT = '承認・拒否するにはエージェントを再開してください。'
const PAUSE_HEADING = 'Kodama を一時停止しますか？'
const PAUSE_BODY =
  '実行中の処理を止め、待機中の入力を取り下げます。再開しても、取り下げた入力は元に戻りません。'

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

  test('Approval disabled while paused, re-enabled after resume', async () => {
    test.setTimeout(600_000)
    const composer = page.getByRole('textbox', { name: 'Kodamaにメッセージ', exact: true })
    const transcript = page.locator('[data-slot="transcript"]')
    const sidebarNav = page.getByRole('navigation', { name: 'エージェント' })
    const probeSidebarButton = sidebarNav.getByRole('button').filter({ hasText: DISPLAY_NAME })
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
    const kodamaStatusCell = kodamaRow.getByRole('cell').nth(1)
    // Hidden pause alertdialogs sit inside the row and reuse the trigger name, so
    // the row trigger is the first 一時停止 match in DOM order.
    const pauseTrigger = kodamaRow.getByRole('button', { name: '一時停止', exact: true }).first()
    const resumeTrigger = kodamaRow.getByRole('button', { name: '再開', exact: true }).first()
    const pauseDialog = page.getByRole('alertdialog').filter({ hasText: PAUSE_HEADING })
    const pauseToast = page.getByText('Kodama を一時停止しました').first()
    const resumeToast = page.getByText('Kodama を再開しました').first()
    const pausedRefusal = page.getByText('一時停止中のため送信できません').first()
    let resumed = false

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

    try {
      // 1. Fresh seeded stack + fake-create. Send '[e2e:create] ProbeFiftyNine | probe59', waitIdle, card enabled. 設定 > Kodama 一時停止, confirm (section 8.1 wording, cf. scenario 35), Esc close.
      await composer.fill(MESSAGE)
      await composer.press('Enter')
      // Poll the pill before waitIdle: right after send the run may not be visible
      // yet, so waitIdle alone could return on a false idle.
      await expect
        .poll(async () => userPillCount(page, SLUG), { timeout: 30_000, intervals: [250] })
        .toBe(1)
      await waitIdle(page)
      expect(await userPillCount(page, SLUG)).toBe(1)
      await expect(composer).toBeEnabled()
      await expect(card).toBeVisible({ timeout: 30_000 })
      await expect(cardHeading).toBeVisible()
      await expect(card).toContainText('New agent: model openai/gpt-6-luna')
      await expect(card.locator('pre')).toContainText('"displayName": "ProbeFiftyNine"')
      await expect(card.locator('pre')).toContainText('"slug": "probe59"')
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
      await expect(card).not.toContainText(PAUSED_TEXT)
      await openAgentsSection()
      await expect(kodamaStatusCell).toHaveText('稼働中')
      await pauseTrigger.click()
      await expect(pauseDialog).toBeVisible()
      await expect(pauseDialog.getByRole('heading', { name: PAUSE_HEADING })).toBeVisible()
      await expect(pauseDialog).toContainText(PAUSE_BODY)
      await pauseDialog.getByRole('button', { name: '一時停止', exact: true }).click()
      await expect(pauseToast).toBeVisible()
      await expect
        .poll(async () => kodamaStatusCell.textContent().catch(() => ''), {
          timeout: 30_000,
          intervals: [250],
        })
        .toContain('一時停止')
      await page.keyboard.press('Escape')
      await expect(settingsDialog).toBeHidden()
      await expect(pausedRefusal).toBeVisible()
      await expect(card).toBeVisible()
      await expect(card).toContainText(PAUSED_TEXT)
      await expect(denyButton).toBeDisabled()
      await expect(approveButton).toBeDisabled()

      // 2. Attempt clicks on disabled buttons (no change), then 設定 > Kodama 再開 (immediate, no confirm), close settings, click 拒否.
      await approveButton.click({ force: true }).catch(() => {})
      await denyButton.click({ force: true }).catch(() => {})
      await expect.poll(async () => card.count(), { timeout: 30_000, intervals: [250] }).toBe(1)
      await expect(denyButton).toBeDisabled()
      await expect(approveButton).toBeDisabled()
      await expect(probeSidebarButton).toHaveCount(0)
      await openAgentsSection()
      await expect(probeRow).toHaveCount(0)
      // Resume is immediate (no confirm dialog): the toast appears straight away.
      await resumeTrigger.click()
      await expect(resumeToast).toBeVisible()
      resumed = true
      await expect
        .poll(async () => kodamaStatusCell.textContent().catch(() => ''), {
          timeout: 30_000,
          intervals: [250],
        })
        .toContain('稼働中')
      await page.keyboard.press('Escape')
      await expect(settingsDialog).toBeHidden()
      await expect(card).toBeVisible()
      await expect(card).not.toContainText(PAUSED_TEXT)
      await expect(denyButton).toBeEnabled()
      await expect(approveButton).toBeEnabled()
      await expect(composer).toBeEnabled()
      // Baseline-delta: earlier serial files leave approval echoes in this transcript.
      const approvalEchoesBefore = await approvalEchoCount()
      await denyButton.click()
      await expect.poll(async () => card.count(), { timeout: 30_000, intervals: [250] }).toBe(0)
      // Poll the denied resume echo before waitIdle so a not-yet-restarted run
      // cannot false-idle.
      await expect
        .poll(async () => (await approvalEchoCount()) - approvalEchoesBefore, {
          timeout: 60_000,
          intervals: [250],
        })
        .toBe(1)
      await waitIdle(page)
      await expect(composer).toBeEnabled()
      expect(await userPillCount(page, SLUG)).toBe(1)
      await openAgentsSection()
      await expect(kodamaStatusCell).toHaveText('稼働中')
      // The denied resume turn has settled (delta echo + idle), so this bounded
      // negative poll only catches a late erroneous creation.
      await expect
        .poll(async () => (await probeRow.count()) + (await probeSidebarButton.count()), {
          timeout: 60_000,
          intervals: [500],
        })
        .toBe(0)
      await page.keyboard.press('Escape')
      await expect(settingsDialog).toBeHidden()
      await expect(page.getByText('エージェントに接続できません')).toHaveCount(0)
      expect(pageErrors).toEqual([])
    } finally {
      // Always resume Kodama (the only seeded working agent) if a failure left
      // it paused, then deny any still-pending card so nothing leaks serially.
      try {
        const pausedVisible = await pausedRefusal.isVisible().catch(() => false)
        const settingsVisible = await settingsDialog.isVisible().catch(() => false)
        if (
          pausedVisible ||
          (settingsVisible && (await resumeTrigger.isVisible().catch(() => false)))
        ) {
          if (!settingsVisible) {
            await settingsButton.click().catch(() => {})
            await expect(settingsDialog)
              .toBeVisible({ timeout: 30_000 })
              .catch(() => {})
            await settingsNav
              .getByRole('button', { name: 'エージェント', exact: true })
              .click()
              .catch(() => {})
          }
          if (await resumeTrigger.isVisible().catch(() => false)) {
            await resumeTrigger.click().catch(() => {})
            resumed = true
          }
        }
      } catch {
        // Best-effort resume only; the original failure stays the signal.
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
        // Best-effort deny only.
      }
      await fakeControl({ delayMs: 0 }).catch(() => {})
    }
    // Reached only when the step assertions passed: Kodama was resumed and the
    // paused refusal is gone.
    expect(resumed).toBe(true)
    await expect(pausedRefusal).toHaveCount(0)
  })
})
