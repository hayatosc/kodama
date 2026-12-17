import { expect, test, type Page } from '@playwright/test'
import {
  ensureWorkspace,
  fakeControl,
  waitIdle,
  waitTranscriptLoaded,
} from '../../../support/boot.ts'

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
    const settingsDialog = page
      .locator('dialog')
      .filter({ has: page.locator('nav[aria-label="設定の項目"]') })
    const agentsRegion = page.getByRole('region', { name: 'エージェント一覧' })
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
    const dialogNotifications = settingsDialog.getByRole('region', { name: '通知' })
    const detailHeading = (name: string) =>
      settingsDialog.getByRole('heading', { name, exact: true })

    const restoreToKodama = async (): Promise<void> => {
      if (!(await settingsDialog.isVisible().catch(() => false))) {
        await settingsButton.click()
        await expect(settingsDialog).toBeVisible({ timeout: 30_000 })
      }
      await settingsNav.getByRole('button', { name: 'エージェント', exact: true }).click()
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

      await nameBox.fill('KodamaX')
      await expect(changeButton).toBeEnabled()
      await nameBox.fill('Kodama')
      await expect(changeButton).toBeDisabled()

      await nameBox.fill(PROBE_NAME)
      await expect(changeButton).toBeEnabled()
      await changeButton.click()
      await expect(detailHeading(PROBE_NAME)).toBeVisible({ timeout: 30_000 })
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

      await expect(page.getByText('エージェントに接続できません')).toHaveCount(0)
    } finally {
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
