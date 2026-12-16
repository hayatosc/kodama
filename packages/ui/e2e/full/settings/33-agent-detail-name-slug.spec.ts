/**
 * Agent detail name/slug (§8.1): the 名前とスラッグ card shows 名前 Kodama and
 * スラッグ assistant with the empty-slug hint, and 変更 enables only while dirty
 * (disabling again at the original value). Renaming to KodamaProbe33 applies with
 * the 名前とスラッグを変更しました toast scoped to the settings dialog 通知 region;
 * the name is then restored to Kodama (in finally, polling the detail heading and
 * agents-table row) so a renamed main agent never poisons later serial scenarios.
 * Empty-slug deletion is never tested on the main agent. Standalone under
 * playwright.config.ts (KODAMA_E2E_SUITE=full) via e2e/boot.ts.
 *
 * @module
 */
import { expect, test, type Page } from '@playwright/test'
import { ensureWorkspace, fakeControl, waitIdle, waitTranscriptLoaded } from '../../boot.ts'

const PROBE_NAME = 'KodamaProbe33'

test.describe.serial('§8 Settings dialog, agents lifecycle and §8.2 credentials', () => {
  let page: Page

  test.beforeAll(async ({ browser }) => {
    test.setTimeout(600_000)
    page = await browser.newPage()
    await page.setViewportSize({ width: 1280, height: 800 })
    await ensureWorkspace(page, 'sk-fake-e2e-key-0123456789')
    await waitTranscriptLoaded(page)
    await waitIdle(page)
    await fakeControl({ delayMs: 0 })
  })

  test.afterAll(async () => {
    await page.close()
  })

  test('Agent detail name/slug: dirty-enable, save, restore', async () => {
    const settingsButton = page.getByRole('button', { name: '設定', exact: true })
    const settingsNav = page.getByRole('navigation', { name: '設定の項目' })
    // The settings dialog is identified by the settings nav it contains; other dialogs
    // (hidden alertdialogs) may linger in the DOM, so visibility is asserted, not detachment.
    const settingsDialog = page
      .locator('dialog')
      .filter({ has: page.locator('nav[aria-label="設定の項目"]') })
    const agentsRegion = page.getByRole('region', { name: 'エージェント一覧' })
    // The agents-table row for the main agent is keyed by its unchanged slug assistant,
    // so the row locator survives the probe rename.
    const kodamaRow = agentsRegion
      .getByRole('table')
      .getByRole('row')
      .filter({ hasText: 'assistant' })
    const nameBox = settingsDialog.getByRole('textbox', { name: '名前', exact: true })
    const slugBox = settingsDialog.getByRole('textbox', { name: 'スラッグ', exact: true })
    const changeButton = settingsDialog.getByRole('button', { name: '変更', exact: true })
    const backButton = settingsDialog.getByRole('button', {
      name: 'エージェントの一覧へ戻る',
      exact: true,
    })
    // Toasts inside settings are scoped to the dialog 通知 region (there is also a page region).
    const dialogNotifications = settingsDialog.getByRole('region', { name: '通知' })
    const detailHeading = (name: string) =>
      settingsDialog.getByRole('heading', { name, exact: true })

    // CRITICAL RESTORE: rename back to Kodama in finally (poll heading/table) — a renamed
    // main agent poisons later serial scenarios. Never test empty-slug deletion here.
    const restoreToKodama = async (): Promise<void> => {
      if (!(await settingsDialog.isVisible().catch(() => false))) {
        await settingsButton.click()
        await expect(settingsDialog).toBeVisible({ timeout: 30_000 })
      }
      await settingsNav.getByRole('button', { name: 'エージェント', exact: true }).click()
      // If the agents list is showing, reopen the main agent detail by its current link name.
      if (await agentsRegion.isVisible().catch(() => false)) {
        const probeLink = agentsRegion.getByRole('link', { name: PROBE_NAME, exact: true })
        const kodamaLink = agentsRegion.getByRole('link', { name: 'Kodama', exact: true })
        if (await probeLink.isVisible().catch(() => false)) {
          await probeLink.click()
        } else if (await kodamaLink.isVisible().catch(() => false)) {
          await kodamaLink.click()
        }
      }
      await expect(nameBox).toBeVisible({ timeout: 30_000 })
      const currentName = await nameBox.inputValue().catch(() => '')
      if (currentName !== 'Kodama') {
        await nameBox.fill('Kodama')
        await expect(changeButton).toBeEnabled({ timeout: 30_000 })
        await changeButton.click()
      }
      // Poll the detail heading, then the agents-table row, until the restore has applied.
      await expect(detailHeading('Kodama')).toBeVisible({ timeout: 30_000 })
      await expect(slugBox).toHaveValue('assistant')
      if (await backButton.isVisible().catch(() => false)) {
        await backButton.click()
      }
      await expect(agentsRegion.getByRole('link', { name: 'Kodama', exact: true })).toBeVisible({
        timeout: 30_000,
      })
    }

    try {
      // 1. Fresh seeded stack. Open 設定 → agents → click link Kodama. Inspect cards.
      await settingsButton.click()
      await expect(settingsDialog).toBeVisible()
      await settingsNav.getByRole('button', { name: 'エージェント', exact: true }).click()
      await expect(agentsRegion).toBeVisible()
      await kodamaRow.getByRole('link', { name: 'Kodama', exact: true }).click()
      await expect(detailHeading('Kodama')).toBeVisible({ timeout: 30_000 })
      await expect(settingsDialog.getByText('稼働中').first()).toBeVisible()
      await expect(
        settingsDialog.getByRole('heading', { name: '名前とスラッグ', exact: true }),
      ).toBeVisible()
      await expect(nameBox).toHaveValue('Kodama')
      await expect(slugBox).toHaveValue('assistant')
      await expect(settingsDialog.getByText('空欄にするとスラッグを削除します')).toBeVisible()
      await expect(changeButton).toBeDisabled()

      // 2. Fill 名前 with KodamaX; read 変更 disabled state; fill back Kodama.
      await nameBox.fill('KodamaX')
      await expect(changeButton).toBeEnabled()
      await nameBox.fill('Kodama')
      await expect(changeButton).toBeDisabled()

      // 3. Rename to KodamaProbe33, click 変更, poll until detail heading and agents-table row show the new name; then rename back to Kodama the same way (finally).
      await nameBox.fill(PROBE_NAME)
      await expect(changeButton).toBeEnabled()
      await changeButton.click()
      // Save applies: poll the detail heading (never a fixed sleep) and assert the toast
      // inside the settings dialog 通知 region; slug stays assistant and 変更 disables again.
      await expect(detailHeading(PROBE_NAME)).toBeVisible({ timeout: 30_000 })
      // .first(): the previous success toast may still be within its 4s window in fast
      // serial runs (strict-mode violation otherwise).
      await expect(
        dialogNotifications.getByText('名前とスラッグを変更しました').first(),
      ).toBeVisible({
        timeout: 30_000,
      })
      await expect(nameBox).toHaveValue(PROBE_NAME)
      await expect(slugBox).toHaveValue('assistant')
      await expect(changeButton).toBeDisabled()
      await backButton.click()
      await expect(agentsRegion.getByRole('link', { name: PROBE_NAME, exact: true })).toBeVisible({
        timeout: 30_000,
      })
      await expect(kodamaRow.getByRole('cell').nth(0)).toContainText('assistant')
      // Rename back to Kodama the same way; the finally block repeats this restore
      // idempotently so an assertion failure above cannot leave the agent renamed.
      await agentsRegion.getByRole('link', { name: PROBE_NAME, exact: true }).click()
      await expect(nameBox).toHaveValue(PROBE_NAME)
      await nameBox.fill('Kodama')
      await expect(changeButton).toBeEnabled()
      await changeButton.click()
      await expect(detailHeading('Kodama')).toBeVisible({ timeout: 30_000 })
      await expect(
        dialogNotifications.getByText('名前とスラッグを変更しました').first(),
      ).toBeVisible({
        timeout: 30_000,
      })
      await expect(slugBox).toHaveValue('assistant')
      await expect(changeButton).toBeDisabled()
      await backButton.click()
      await expect(agentsRegion.getByRole('link', { name: 'Kodama', exact: true })).toBeVisible({
        timeout: 30_000,
      })
      await expect(kodamaRow.getByRole('cell').nth(0)).toContainText('assistant')

      // 4. Check failure conditions: 変更 enabled while pristine, saved name never applies, or restore fails — covered by the assertions above (delayMs stays 0 through fakeControl reset in finally).
      await expect(page.getByText('エージェントに接続できません')).toHaveCount(0)
    } finally {
      // Restore the seeded name even when an assertion failed mid-rename, then close
      // settings with Escape so later serial tests start clean.
      await restoreToKodama().catch(() => {})
      if (await settingsDialog.isVisible().catch(() => false)) {
        await page.keyboard.press('Escape').catch(() => {})
        await expect(settingsDialog)
          .toBeHidden()
          .catch(() => {})
      }
      await fakeControl({ delayMs: 0 }).catch(() => {})
    }
  })
})
