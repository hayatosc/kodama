// Round-1 plan scenario 08 (approval card) is superseded by this fake-create scenario.

/**
 * Approval card for create_agent (ask policy) (§5, Appendix 82 fake-create): the
 * fake provider emits a step-0 create_agent call for the [e2e:create] message, the
 * deferred result returns to the model and the turn finishes idle, and a pending
 * approval card appears at conversation end instead of a plain tool row. Generator
 * probe observed the card heading 'create_agent の実行に承認が必要です', the reason
 * 'New agent: model openai/gpt-6-luna, tools web_search, web_fetch,
 * mcp_registration, send_outbox, create_agent.', pretty-printed args JSON in a
 * <pre>, and a '期限 {M/D HH:mm}' line with 拒否/承認 enabled. No probe agent may
 * exist before a decision; the pending card is denied in finally (side-effect-free)
 * so no approval leaks into later serial runs. Standalone under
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
const SLUG = 'probe56'
const DISPLAY_NAME = 'ProbeFiftySix'
const MESSAGE = '[e2e:create] ProbeFiftySix | probe56 | You are a probe.'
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

  test('Approval card appears for create_agent (ask policy)', async () => {
    const panel = page.getByRole('complementary', { name: 'エージェントの詳細' })
    const toolsTab = panel
      .getByRole('tablist', { name: '表示する内容' })
      .getByRole('tab', { name: 'ツール' })
    const toolsPanel = panel.getByRole('tabpanel', { name: 'ツール' })
    const createSelect = toolsPanel.getByRole('combobox', {
      name: 'create_agent の方針',
      exact: true,
    })
    const createSwitch = toolsPanel.getByRole('switch', {
      name: 'create_agent',
      exact: true,
    })
    const composer = page.getByRole('textbox', { name: 'Kodamaにメッセージ', exact: true })
    const transcript = page.locator('[data-slot="transcript"]')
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
    let cleaned = false

    try {
      // 1. Fresh seeded stack + fixture fake-create ([e2e:create] emits create_agent; Appendix 82). Precondition in ツール tab: create_agent switch checked, select 'create_agent の方針' = 確認 (probe: defaultToolPolicy ask, risk high). Send '[e2e:create] ProbeFiftySix | probe56 | You are a probe.', poll waitIdle.
      await expect(panel).toBeVisible()
      await toolsTab.click()
      await expect(toolsTab).toHaveAttribute('aria-selected', 'true')
      // Precondition only: poll the seeded ask policy, never change it.
      await expect(createSwitch).toBeChecked({ timeout: 30_000 })
      await expect(createSelect).toHaveValue('ask')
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
      // Deferred result returned to the model: exactly one fake echo in transcript.
      await expect
        .poll(
          async () => {
            const text = (await transcript.textContent()) ?? ''
            return text.split('fake-answer[' + MESSAGE + ']').length - 1
          },
          { timeout: 30_000, intervals: [250] },
        )
        .toBe(1)
      await expect(card).toBeVisible({ timeout: 30_000 })
      await expect(cardHeading).toBeVisible()
      await expect(card).toContainText(
        'Tool create_agent requires operator approval before execution.',
      )
      await expect(card).toContainText('New agent: model openai/gpt-6-luna')
      const argsPre = card.locator('pre')
      await expect(argsPre).toBeVisible()
      await expect(argsPre).toContainText('"displayName": "ProbeFiftySix"')
      await expect(argsPre).toContainText('"slug": "probe56"')
      await expect(argsPre).toContainText('"systemPrompt": "You are a probe."')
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
      await expect(page.getByText('エージェントに接続できません')).toHaveCount(0)
      expect(pageErrors).toEqual([])

      // 2. Open 設定 > エージェント table before deciding anything.
      await settingsButton.click()
      await expect(settingsDialog).toBeVisible()
      await settingsNav.getByRole('button', { name: 'エージェント', exact: true }).click()
      await expect(agentsRegion).toBeVisible()
      await expect(agentsTable).toBeVisible()
      await expect(agentsTable.getByRole('row').filter({ hasText: 'assistant' })).toHaveCount(1)
      await expect(probeRow).toHaveCount(0)
      await expect(probeNameRow).toHaveCount(0)
    } finally {
      // Deny is side-effect-free: settle the pending card here so no approval
      // leaks serially. Best-effort so the original failure stays the signal.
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
          cleaned = true
        } else {
          cleaned = true
        }
      } catch {
        cleaned = false
      }
      await fakeControl({ delayMs: 0 }).catch(() => {})
    }
    // Reached only when the step assertions passed: the finally deny must have
    // left no pending card behind.
    expect(cleaned).toBe(true)
    await expect(card).toHaveCount(0)
  })
})
