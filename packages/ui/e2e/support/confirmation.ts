import { expect, type Locator } from '@playwright/test'

export async function setConfirmation(panel: Locator, permission: 'standard' | 'allow' | 'ask') {
  const choice = panel.getByRole('combobox', { name: '実行時の確認' })
  await expect(choice).toBeEnabled()
  if ((await choice.inputValue()) === permission) return
  const saved = panel
    .page()
    .waitForResponse((response) => new URL(response.url()).pathname.endsWith('/saveSettings'))
  await choice.selectOption(permission)
  expect((await saved).ok()).toBe(true)
  await expect(choice).toHaveValue(permission)
}
