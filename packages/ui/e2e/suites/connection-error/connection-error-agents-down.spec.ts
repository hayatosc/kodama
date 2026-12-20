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
    const recoveryGuidance = page.getByText(
      'しばらく待ってから再試行してください。改善しない場合は管理者に連絡してください。',
    )
    const retryButton = page.getByRole('button', { name: '再試行' })
    const emptyTitle = page.getByText('エージェントはまだいません')
    const missingCredentialGuidance = page.getByText(
      'プロバイダーを接続すると、最初のエージェントを作成できます。',
    )
    const kodamaComposer = page.getByRole('textbox', { name: 'Kodamaにメッセージ' })

    await page.goto('/')
    await expect(errorTitle).toBeVisible({ timeout: 60_000 })
    await expect(recoveryGuidance).toBeVisible()
    await expect(page.getByText(/AGENT_SERVICE/)).toHaveCount(0)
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

    await Promise.all([
      page.waitForResponse((response) => new URL(response.url()).pathname.endsWith('/workspace')),
      retryButton.click(),
    ])
    await expect(errorTitle).toBeVisible()
    await expect(recoveryGuidance).toBeVisible()
    await expect(page.getByText(/AGENT_SERVICE/)).toHaveCount(0)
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
    await expect(recoveryGuidance).toHaveCount(0)
    await expect(missingCredentialGuidance).toBeVisible()
    await expect(kodamaComposer).toHaveCount(0)

    expect(pageErrors).toEqual([])
  })
})
