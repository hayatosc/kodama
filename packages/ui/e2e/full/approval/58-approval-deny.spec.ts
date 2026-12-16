// Round-1 plan scenario 08 (approval card) is superseded by this fake-create scenario.

/**
 * Approval deny executes nothing (§5/§9): after 拒否 inside the pending card,
 * the card disappears, the denied result returns to the model as a single
 * approval-event resume turn ('Operator denied deferred tool call … Do NOT
 * invoke create_agent'), the turn ends idle with exactly one pill/echo cycle,
 * and no probe58 agent appears in the settings table or sidebar. Generator
 * probe observed fakeState slice kinds [tool, text, text] — the step-0
 * create_agent call, the deferred-result text, and the denied-event text —
 * with no second tool call. Absence is asserted only after that resume turn
 * has settled, so nothing pending remains that could still create the agent.
 * Standalone under playwright.config.ts (KODAMA_E2E_SUITE=full) via e2e/boot.ts.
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
const SLUG = 'probe58'
const DISPLAY_NAME = 'ProbeFiftyEight'
const MESSAGE = '[e2e:create] ProbeFiftyEight | probe58'
const HEADING = 'create_agent の実行に承認が必要です'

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

  test('Approval deny executes nothing', async () => {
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
    const probeNameRow = agentsTable.getByRole('row').filter({ hasText: DISPLAY_NAME })
    const kodamaRow = agentsTable.getByRole('row').filter({ hasText: 'assistant' })
    const callsBefore = (await fakeState()).calls.length

    try {
      // 1. Fresh seeded stack + fake-create. Send '[e2e:create] ProbeFiftyEight | probe58', waitIdle, assert card, click 拒否.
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
      await expect(card.locator('pre')).toContainText('"displayName": "ProbeFiftyEight"')
      await expect(card.locator('pre')).toContainText('"slug": "probe58"')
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
      // Baseline: earlier serial files (56) leave their own approval-event echo with the
      // same prefix in this shared transcript — count the delta, not the absolute total.
      const approvalEchoesBefore =
        ((await transcript.textContent()) ?? '').split(
          'fake-answer[[Event source=approval (create_agent)]',
        ).length - 1
      await denyButton.click()
      // Pending-only feed: the card disappears (SPEC §12 S8 solved-state rendering
      // is suspect, so disappearance only is asserted).
      await expect.poll(async () => card.count(), { timeout: 30_000, intervals: [250] }).toBe(0)
      // Denied result returns to the model: exactly one approval-event resume echo.
      // Poll it before waitIdle so a not-yet-restarted run cannot false-idle.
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
      await expect
        .poll(
          async () => {
            const text = (await transcript.textContent()) ?? ''
            return text.includes('承認 から 1 件') &&
              text.includes('Operator denied deferred tool call') &&
              text.includes('Do NOT invoke create_agent')
              ? text
              : ''
          },
          { timeout: 30_000, intervals: [250] },
        )
        .not.toBe('')
      await waitIdle(page)
      await expect(composer).toBeEnabled()
      expect(await userPillCount(page, SLUG)).toBe(1)
      await expect
        .poll(
          async () => {
            const text = (await transcript.textContent()) ?? ''
            return text.split('fake-answer[' + MESSAGE + ']').length - 1
          },
          { timeout: 30_000, intervals: [250] },
        )
        .toBe(1)
      // No success/already-decided toast for a clean deny (§5).
      await expect(page.getByText('すでに拒否されています')).toHaveCount(0)
      await expect(page.getByText('すでに承認されています')).toHaveCount(0)
      // fakeState: step-0 tool, deferred text, denied-event text — no second tool call.
      await expect
        .poll(
          async () => {
            const state = await fakeState().catch(() => null)
            return state === null ? -1 : state.calls.slice(callsBefore).length
          },
          { timeout: 60_000, intervals: [250] },
        )
        .toBe(3)
      const slice = (await fakeState()).calls.slice(callsBefore)
      expect(slice.map((call) => call.kind)).toEqual(['tool', 'text', 'text'])
      expect(slice.map((call) => call.status)).toEqual(['completed', 'completed', 'completed'])
      const deniedText = slice[2]?.lastUserText ?? ''
      expect(deniedText).toContain('Operator denied deferred tool call')
      expect(deniedText).toContain('Do NOT invoke create_agent')

      // 2. Poll settings table and sidebar for probe58.
      await expect(kodamaSidebarButton).toContainText('メイン')
      await settingsButton.click()
      await expect(settingsDialog).toBeVisible()
      await settingsNav.getByRole('button', { name: 'エージェント', exact: true }).click()
      await expect(agentsRegion).toBeVisible()
      await expect(agentsTable).toBeVisible()
      await expect(kodamaRow).toHaveCount(1)
      // Bounded negative poll: the denied resume turn has already settled above
      // (fakeState slice complete), so no pending creation remains — a probe58
      // row/entry appearing late would still be caught here.
      await expect
        .poll(async () => (await probeRow.count()) + (await probeSidebarButton.count()), {
          timeout: 60_000,
          intervals: [500],
        })
        .toBe(0)
      await expect(probeNameRow).toHaveCount(0)
      await expect(page.getByText('エージェントに接続できません')).toHaveCount(0)
      expect(pageErrors).toEqual([])
    } finally {
      // Best-effort: close settings and deny a still-pending card (only reachable
      // when a step above failed before the deny click) so nothing leaks serially.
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
        // Best-effort cleanup only; the original failure stays the signal.
      }
      await fakeControl({ delayMs: 0 }).catch(() => {})
    }
  })
})
