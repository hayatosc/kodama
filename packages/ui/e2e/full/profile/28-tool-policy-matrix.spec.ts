/**
 * Tool policy select/switch disabled matrix (§7, plan divergence D7): an enabled
 * tool's select is editable and its switch toggles membership; an off tool's select
 * is disabled while its switch stays enabled; locked memory-extension tools are
 * checked+disabled with editable selects. Toggling current_time off disables only
 * its select. A restore send settles the settings autosave (the send path waits for
 * saves to apply, §9) so the seeded on-state is persisted, not just shown locally.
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

const TOKEN = 'TOOL28TOKEN'
const MEMORY_TOOLS = [
  'memory_search',
  'remember',
  'history_search',
  'skill_read',
  'task_write',
  'task_read',
]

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

  test('ツール tab policy select / switch disabled matrix', async () => {
    const panel = page.getByRole('complementary', { name: 'エージェントの詳細' })
    const toolsTab = panel.getByRole('tablist', { name: '表示する内容' }).getByRole('tab', {
      name: 'ツール',
    })
    const toolsPanel = panel.getByRole('tabpanel', { name: 'ツール' })
    const selectFor = (tool: string) =>
      toolsPanel.getByRole('combobox', { name: tool + ' の方針', exact: true })
    const switchFor = (tool: string) => toolsPanel.getByRole('switch', { name: tool, exact: true })
    const currentSelect = selectFor('current_time')
    const currentSwitch = switchFor('current_time')

    try {
      // 1. Fresh seeded stack. Open ツール tab. For representative tools read select
      // (role combobox, name {tool} の方針, options 許可/自動/確認/拒否) and switch
      // (role switch, name = tool name) states via isDisabled/aria-checked.
      await expect(panel).toBeVisible()
      await toolsTab.click()
      await expect(toolsTab).toHaveAttribute('aria-selected', 'true')

      // current_time: on, allow （許可）.
      await expect(currentSelect).toBeEnabled()
      await expect(currentSelect).toHaveValue('allow')
      await expect(currentSelect.locator('option')).toHaveText(['許可', '自動', '確認', '拒否'])
      await expect(currentSwitch).toBeChecked()
      await expect(currentSwitch).toBeEnabled()

      // create_agent: on, ask （確認）.
      await expect(selectFor('create_agent')).toBeEnabled()
      await expect(selectFor('create_agent')).toHaveValue('ask')
      await expect(switchFor('create_agent')).toBeChecked()
      await expect(switchFor('create_agent')).toBeEnabled()

      // create_artifact: off — select disabled, switch unchecked but enabled (D7).
      await expect(selectFor('create_artifact')).toBeDisabled()
      await expect(switchFor('create_artifact')).toBeChecked({ checked: false })
      await expect(switchFor('create_artifact')).toBeEnabled()

      // Memory-extension tools: locked on — switch checked+disabled, select enabled.
      for (const tool of MEMORY_TOOLS) {
        await expect(selectFor(tool)).toBeEnabled()
        await expect(selectFor(tool)).toHaveValue('allow')
        await expect(switchFor(tool)).toBeChecked()
        await expect(switchFor(tool)).toBeDisabled()
      }

      // 2. Toggle current_time switch off, poll until its select becomes disabled,
      // then toggle back on. Restore in finally.
      await currentSwitch.click()
      await expect(currentSwitch).toBeChecked({ checked: false })
      await expect(currentSelect).toBeDisabled()
      // Off-state disables only the policy select; the switch itself stays enabled.
      await expect(currentSwitch).toBeEnabled()
      await currentSwitch.click()
      await expect(currentSwitch).toBeChecked()
      await expect(currentSwitch).toBeEnabled()
      await expect(currentSelect).toBeEnabled()
      await expect(currentSelect).toHaveValue('allow')
      // No save button: the change autosaves (§7).
      await expect(toolsPanel.getByRole('button', { name: '保存' })).toHaveCount(0)
      // Prove the restored on-state persisted: the send path settles pending settings
      // saves before admission (§9), so this turn cannot be admitted until the
      // restored configuration is applied.
      const composer = page.getByLabel(/にメッセージ/)
      await composer.fill(TOKEN)
      await composer.press('Enter')
      await expect
        .poll(async () => userPillCount(page, TOKEN), { timeout: 30_000, intervals: [250] })
        .toBe(1)
      await waitIdle(page)
      expect(await userPillCount(page, TOKEN)).toBe(1)
      await expect(
        page.locator('[data-slot="transcript"]').getByText('fake-answer[' + TOKEN + ']'),
      ).toHaveCount(1)

      // 3. Check failure conditions: a locked memory switch can be turned off, an off
      // tool's select is editable, options differ from 許可/自動/確認/拒否, or state
      // does not restore after toggling back — covered by the matrix assertions, the
      // locked-switch disabled checks, the options check and the persisted-restore
      // send above.
      await expect(currentSwitch).toBeChecked()
      await expect(currentSelect).toBeEnabled()
      await expect(page.getByText('エージェントに接続できません')).toHaveCount(0)
      expect(pageErrors).toEqual([])
    } finally {
      // Restore current_time on (seeded state) even if an assertion failed mid-toggle.
      const stillChecked = await switchFor('current_time')
        .isChecked()
        .catch(() => true)
      if (!stillChecked) {
        await switchFor('current_time')
          .click()
          .catch(() => {})
      }
      await fakeControl({ delayMs: 0 }).catch(() => {})
    }
  })
})
