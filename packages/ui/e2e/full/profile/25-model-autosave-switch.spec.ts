/**
 * Provider/model autosave switch inside openai and restore (§7): opening the
 * モデル picker, searching GPT-5.1 and selecting the exact GPT-5.1 option autosaves
 * with no save button (600ms debounce); the picker button name and the settings
 * agents 設定 applied/latest parity are polled, never a fixed sleep. A subsequent
 * send still echoes via the fake provider (model name ignored, §1). Restoring
 * GPT-6 Luna in finally leaves the seeded model and applied parity intact.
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

const TOKEN = 'MODEL25TOKEN'

test.describe.serial('§7 Profile panel (detail/memory/tools)', () => {
  let page: Page
  const pageErrors: string[] = []

  test.beforeAll(async ({ browser }) => {
    test.setTimeout(600_000)
    page = await browser.newPage()
    page.on('pageerror', (error) => {
      pageErrors.push(String(error))
    })
    await page.setViewportSize({ width: 1280, height: 800 })
    await ensureWorkspace(page, 'sk-fake-e2e-key-0123456789')
    await waitTranscriptLoaded(page)
    await waitIdle(page)
    await fakeControl({ delayMs: 0 })
  })

  test.afterAll(async () => {
    await page.close()
  })

  test('Provider/model autosave switch inside openai and restore', async () => {
    const panel = page.getByRole('complementary', { name: 'エージェントの詳細' })
    const detailsTab = panel.getByRole('tablist', { name: '表示する内容' }).getByRole('tab', {
      name: '詳細',
    })
    const modelButton = panel.getByRole('button', { name: /^モデル / })
    const providerButton = panel.getByRole('button', { name: /^プロバイダー / })
    const composer = page.getByLabel(/にメッセージ/)
    const transcript = page.locator('[data-slot="transcript"]')
    // Toasts overlay the profile panel; dismiss them before panel clicks.
    const closeToasts = async (): Promise<void> => {
      const closers = page.getByRole('button', { name: '通知を閉じる' })
      for (let i = 0; i < 10; i++) {
        if ((await closers.count().catch(() => 0)) === 0) break
        await closers
          .first()
          .click()
          .catch(() => {})
      }
    }
    const currentModelText = async (): Promise<string> =>
      (await modelButton.textContent().catch(() => '')) ?? ''
    // Picker buttons are transiently disabled right after load/settings close (D10): poll enabled first.
    const selectModel = async (model: string): Promise<void> => {
      await closeToasts()
      await expect(modelButton).toBeEnabled({ timeout: 30_000 })
      await modelButton.click()
      await page.getByRole('combobox', { name: 'モデルを検索' }).fill(model)
      // Current option carries a （選択中） suffix; allow it so selecting the already-current
      // model in shared serial runs (e.g. GPT-5.1 left by an earlier file) still works.
      await page
        .getByRole('option', {
          name: new RegExp('^' + model.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '(（選択中）)?$'),
        })
        .click()
      await expect
        .poll(async () => currentModelText(), { timeout: 30_000, intervals: [250] })
        .toContain(model)
    }
    // Settings agents row 設定 column must reach applied/latest parity (X / X style, never a fixed version).
    const expectAppliedParity = async (): Promise<void> => {
      await closeToasts()
      await page.getByRole('button', { name: '設定' }).first().click()
      const kodamaRow = page
        .getByRole('region', { name: 'エージェント一覧' })
        .getByRole('row')
        .filter({ hasText: 'assistant' })
      const settingsCell = kodamaRow.getByRole('cell').nth(2)
      await expect
        .poll(
          async () => {
            const text = ((await settingsCell.textContent().catch(() => '')) ?? '').trim()
            const match = /^(\d+) \/ (\d+)$/.exec(text)
            return match !== null && match[1] === match[2] ? text : ''
          },
          { timeout: 30_000, intervals: [250] },
        )
        .not.toBe('')
      await page.keyboard.press('Escape')
    }

    try {
      // 1. Fresh seeded stack. Open モデル picker, search GPT-5.1, select the exact GPT-5.1 option (not other GPT-5.1 variants). Wait by polling settings agents 設定 column or picker button name, never a fixed delay (§7: busy/effective application is polled, desired ≠ applied is legitimate). Button becomes モデル GPT-5.1 after autosave (600ms debounce, no save button, §7); a subsequent send still echoes via the fake provider (model name is ignored by the fake, §1). Target is GPT-5.1 rather than the plan's GPT-4: GPT-4's small context window fails model calls once a long shared serial history accumulates (observed in the full run; standalone short histories pass).
      await expect(panel).toBeVisible()
      await detailsTab.click()
      await expect(detailsTab).toHaveAttribute('aria-selected', 'true')
      await expect(providerButton).toHaveText(/openai/)
      await expect(panel.getByRole('button', { name: '保存', exact: true })).toHaveCount(0)
      await selectModel('GPT-5.1')
      await expect(page.getByRole('button', { name: 'モデル GPT-5.1', exact: true })).toBeVisible()
      await expectAppliedParity()
      await composer.fill(TOKEN)
      await composer.press('Enter')
      // Poll placement first: right after Enter the run has not started, so waitIdle alone can report false idle.
      await expect
        .poll(async () => userPillCount(page, TOKEN), { timeout: 30_000, intervals: [250] })
        .toBe(1)
      await waitIdle(page)
      expect(await userPillCount(page, TOKEN)).toBe(1)
      // Poll with a generous window: after a model switch in a long shared serial run
      // the applied-config turn can take well over the 15s default expect timeout.
      await expect
        .poll(async () => transcript.getByText('fake-answer[' + TOKEN + ']').count(), {
          timeout: 60_000,
          intervals: [250],
        })
        .toBe(1)

      // 2. Switch back to GPT-6 Luna the same way, in finally. Picker restored to モデル GPT-6 Luna; settings agents row for Kodama returns to applied/latest parity (1 / 1 style, §8.1) once applied.
      await selectModel('GPT-6 Luna')
      await expect(
        page.getByRole('button', { name: 'モデル GPT-6 Luna', exact: true }),
      ).toBeVisible()
      await expectAppliedParity()

      // 3. Check failure conditions: a save button is required/present, selection never applies within poll timeout, or restore does not return to GPT-6 Luna — covered by the no-save-button count, the polled picker-name/parity assertions and the restore assertions above. Provider is never switched away from openai in this scenario.
      await expect(providerButton).toHaveText(/openai/)
      await expect(page.getByText('エージェントに接続できません')).toHaveCount(0)
      expect(pageErrors).toEqual([])
    } finally {
      // ALWAYS restore the seeded model, even when an assertion failed mid-switch.
      if (!(await currentModelText()).includes('GPT-6 Luna')) {
        await page.keyboard.press('Escape').catch(() => {})
        await selectModel('GPT-6 Luna').catch(() => {})
      }
      await fakeControl({ delayMs: 0 }).catch(() => {})
    }
  })
})
