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

    await page.goto('/')
    await expect(errorTitle).toBeVisible({ timeout: 60_000 })
    await expect(agentServiceText).toBeVisible()
    await expect(retryButton).toBeVisible()
    await expect(emptyTitle).toHaveCount(0)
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

    const stateRoot = process.env.KODAMA_E2E_STATE_ROOT
    if (!stateRoot) {
      throw new Error(
        'KODAMA_E2E_STATE_ROOT is not set (run under playwright.config.ts (KODAMA_E2E_SUITE=connection-error))',
      )
    }
    mkdirSync(stateRoot, { recursive: true })
    writeFileSync(path.join(stateRoot, 'agents-enabled'), '')

    const recoveryDeadline = Date.now() + 180_000
    while (Date.now() < recoveryDeadline) {
      if (await emptyTitle.isVisible().catch(() => false)) break
      if (await retryButton.isVisible().catch(() => false)) {
        await retryButton.click().catch(() => {})
      }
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

    expect(pageErrors).toEqual([])
  })
})
