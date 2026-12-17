import { expect, type Locator } from '@playwright/test'

export async function setConfirmation(panel: Locator, permission: 'standard' | 'allow') {
  const name = permission === 'standard' ? '重要な操作のみ確認する' : 'すべて許可する'
  const choice = panel.getByRole('radio', { name })
  await expect(choice).toBeEnabled()
  if (await choice.isChecked()) return
  // The draft changes synchronously, but closing the page can discard a debounced save.
  const saved = panel
    .page()
    .waitForResponse((response) => new URL(response.url()).pathname.endsWith('/saveSettings'))
  await choice.check()
  expect((await saved).ok()).toBe(true)
  await expect(choice).toBeChecked()
}
