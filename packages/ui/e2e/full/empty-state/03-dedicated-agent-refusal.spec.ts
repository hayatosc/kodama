/**
 * Dedicated agent conversation (§5/§6): the Memory agent conversation stays readable
 * while its composer refuses sending with the exact unavailable text, both as the
 * disabled textarea's accessible name and as the status inside 送信前のメッセージ.
 * SPEC §12 S6 is FIXED: dedicated agents are never subscribed, so their conversation
 * settles loaded-empty (data-loaded=true) instead of loading forever, and their
 * profile pickers are disabled (operations unsupported). Standalone under
 * playwright.config.ts (KODAMA_E2E_SUITE=full) via e2e/boot.ts. Divergence D9: a disabled 送信 button still renders under the
 * refusal textbox, so its disabled state (not its absence) is asserted.
 *
 * @module
 */
import { expect, test, type Page } from '@playwright/test'
import { ensureWorkspace, fakeControl, waitIdle, waitTranscriptLoaded } from '../../boot.ts'

const REFUSAL = 'このエージェントにはメッセージを送信できません'

test.describe.serial('§3 Empty state and §4 Agent list', () => {
  let page: Page
  const pageErrors: string[] = []

  test.beforeAll(async ({ browser }) => {
    test.setTimeout(600_000)
    page = await browser.newPage()
    page.on('pageerror', (error) => {
      pageErrors.push(String(error))
    })
    await ensureWorkspace(page, 'sk-fake-e2e-key-0123456789')
    await waitTranscriptLoaded(page)
    await waitIdle(page)
    await fakeControl({ delayMs: 0 })
  })

  test.afterAll(async () => {
    await page.close()
  })

  test('Dedicated agent conversation is readable but refuses sending', async () => {
    const nav = page.getByRole('navigation', { name: 'エージェント' })
    const kodamaRow = nav.getByRole('button', { name: /^メイン Kodama/ })
    const memoryRow = nav.getByRole('button', { name: /Memory agent/ })
    const main = page.getByRole('main', { name: 'Memory agent との会話' })
    const refusalBox = page.getByRole('textbox', { name: REFUSAL })
    const preSendGroup = page.getByRole('group', { name: '送信前のメッセージ' })

    try {
      // 1. Fresh seeded stack. Open Memory agent from the sidebar.
      await memoryRow.click()
      await expect(main).toBeVisible()
      await expect(main.getByRole('region', { name: '会話履歴' })).toBeAttached()
      // Dedicated conversations settle loaded-empty (no subscription ever arrives).
      await expect(page.locator('[data-slot="transcript"]')).toHaveAttribute('data-loaded', 'true')
      // Profile pickers are disabled for a non-readable agent (operations unsupported).
      const panel = page.getByRole('complementary', { name: 'エージェントの詳細' })
      await expect(panel.getByRole('button', { name: /^プロバイダー / })).toBeDisabled()
      await expect(panel.getByRole('button', { name: /^モデル / })).toBeDisabled()
      await expect(refusalBox).toBeDisabled()
      await expect(preSendGroup.getByRole('status')).toHaveText(REFUSAL)
      // D9: a disabled 送信 button still renders under the refusal textbox.
      await expect(main.getByRole('button', { name: '送信' })).toBeDisabled()

      // 2. Settled-empty dedicated conversation: §10 invariants (no pageerror, no
      // connection-error screen, composer refusal state matches, §10.1-10.3).
      await expect(page.getByText('エージェントに接続できません')).toHaveCount(0)
      expect(pageErrors).toEqual([])

      // 3. Check failure conditions: composer enabled for the dedicated agent, refusal text
      // differs, or any pageerror/console error occurs (§10) — covered by the disabled /
      // exact-text / pageerror assertions above.
    } finally {
      // Navigate back to the Kodama (main) conversation so later tests in a shared full
      // run start from the main agent.
      await kodamaRow.click().catch(() => {})
      await fakeControl({ delayMs: 0 }).catch(() => {})
    }
  })
})
