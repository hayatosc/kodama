/**
 * Connection-error screen (§3) via the agents-down stack variant: the
 * `playwright.config.ts (KODAMA_E2E_SUITE=connection-error)` stack starts only the fake provider and the UI
 * against an EMPTY dev registry (no agents Worker, no seeded workspace), so the UI's
 * server-side AGENT_SERVICE binding cannot resolve and it renders
 * エージェントに接続できません with a manual 再試行 button and no auto-retry. Route
 * interception cannot reproduce this from the browser (every request is UI-origin; the
 * binding is server-side), so the test withholds the Worker for real and later writes the
 * `agents-enabled` trigger file under KODAMA_E2E_STATE_ROOT, which makes serve-stack
 * migrate and spawn the agents Worker against a fresh DB; manual retry then lands on the
 * fresh-installation empty state, not a seeded Kodama workspace. This spec lives in
 * e2e/connection-error/ (outside e2e/full/) on purpose: it must run ONLY under the
 * connection-error config, whose agents-down stack the full-suite config must never collect.
 * No boot.ts workspace helpers are used (there is no seeded workspace to ensure).
 *
 * @module
 */
import { mkdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { expect, test } from '@playwright/test'

test.describe('§3 Empty state and §4 Agent list', () => {
  test('Connection-error screen via agents-down stack variant', async ({ page }) => {
    test.setTimeout(600_000)
    const pageErrors: string[] = []
    page.on('pageerror', (error) => {
      pageErrors.push(String(error))
    })

    const errorTitle = page.getByText('エージェントに接続できません')
    const agentServiceText = page.getByText(/AGENT_SERVICE/)
    const retryButton = page.getByRole('button', { name: '再試行' })
    const emptyTitle = page.getByText('エージェントはまだいません')
    const missingCredentialGuidance = page.getByText(
      'openai の認証情報を登録すると、最初のエージェントを作成できます。',
    )
    const kodamaComposer = page.getByRole('textbox', { name: 'Kodamaにメッセージ' })

    // 1. NOT seeded stack: fixture serve-stack-agents-down +
    // playwright.config.ts (KODAMA_E2E_SUITE=connection-error) (Appendix 82) - fake + UI only, EMPTY
    // registry, no agents worker. goto / without seed.
    // expect: Title 'エージェントに接続できません', explanation naming AGENT_SERVICE,
    // button 再試行; still visible after >=5s poll with no click (no auto-retry).
    await page.goto('/')
    await expect(errorTitle).toBeVisible({ timeout: 60_000 })
    await expect(agentServiceText).toBeVisible()
    await expect(retryButton).toBeVisible()
    await expect(emptyTitle).toHaveCount(0)
    // No-click window: the poll only succeeds once 5s have elapsed AND the error
    // screen is still visible, so a silent auto-recovery (or any auto-retry that
    // clears the screen) fails here. No exact timing beyond the >=5s floor is asserted.
    const noClickStartedAt = Date.now()
    await expect
      .poll(
        async () => {
          if (!(await errorTitle.isVisible().catch(() => false))) return false
          return Date.now() - noClickStartedAt >= 5_000
        },
        { timeout: 15_000, intervals: [500] },
      )
      .toBe(true)
    await expect(retryButton).toBeVisible()

    // 2. Click 再試行 while down (poll).
    // expect: While down the same error persists (manual retry re-reads only).
    await retryButton.click()
    await expect
      .poll(async () => errorTitle.isVisible().catch(() => false), {
        timeout: 30_000,
        intervals: [500],
      })
      .toBe(true)
    await expect(agentServiceText).toBeVisible()
    await expect(retryButton).toBeVisible()
    await expect(emptyTitle).toHaveCount(0)

    // 3. Write agents-enabled trigger file under KODAMA_E2E_STATE_ROOT (node fs;
    // serve-stack watcher spawns migrate+agents on the fresh DB).
    const stateRoot = process.env.KODAMA_E2E_STATE_ROOT
    if (!stateRoot) {
      throw new Error(
        'KODAMA_E2E_STATE_ROOT is not set (run under playwright.config.ts (KODAMA_E2E_SUITE=connection-error))',
      )
    }
    mkdirSync(stateRoot, { recursive: true })
    writeFileSync(path.join(stateRoot, 'agents-enabled'), '')

    // 4. Poll recovery: repeatedly click 再試行 (bounded loop, <=180s) until the
    // fresh-DB empty state 'エージェントはまだいません' is visible and the error
    // screen is hidden.
    // expect: After start + 再試行 the error is gone and the empty state names the
    // missing openai credential (plan §3) - a fresh DB, NOT a seeded Kodama composer.
    const recoveryDeadline = Date.now() + 180_000
    while (Date.now() < recoveryDeadline) {
      if (await emptyTitle.isVisible().catch(() => false)) break
      if (await retryButton.isVisible().catch(() => false)) {
        await retryButton.click().catch(() => {})
      }
      // Bounded 2s poll window between manual retries; a miss just loops and retries.
      await expect
        .poll(async () => emptyTitle.isVisible().catch(() => false), {
          timeout: 2_000,
          intervals: [500],
        })
        .toBe(true)
        .catch(() => {})
    }
    await expect(emptyTitle).toBeVisible()
    await expect(errorTitle).toHaveCount(0)
    await expect(agentServiceText).toHaveCount(0)
    await expect(missingCredentialGuidance).toBeVisible()
    await expect(kodamaComposer).toHaveCount(0)

    // Check failure conditions: auto-recovery without the trigger (covered by the
    // no-click window), the error persisting after agents start (covered by the
    // bounded recovery loop), or landing anywhere other than the fresh empty state
    // (covered by the guidance + no-Kodama-composer assertions above).
    expect(pageErrors).toEqual([])
  })
})
