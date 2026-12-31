import { expect, test } from '@playwright/test'
import { ensureWorkspace, waitIdle, waitTranscriptLoaded } from '../../../support/boot.ts'

test('a reply that needs another model opens the list of models', async ({ page }) => {
  await ensureWorkspace(page, 'sk-fake-e2e-key-0123456789')
  await waitTranscriptLoaded(page)
  await waitIdle(page)
  const composer = page.getByLabel(/にメッセージ/)
  await composer.fill('[e2e:missing-model] こんにちは')
  await composer.press('Enter')
  const change = page.getByRole('button', { name: 'モデルを変更' })
  const search = page.getByRole('combobox', { name: 'モデルを検索' })
  for (const width of [1440, 1100, 390]) {
    await page.setViewportSize({ width, height: 800 })
    await change.click()
    await expect(search).toBeFocused()
    await expect(page.getByRole('option').first()).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(search).toBeHidden()
    if (width < 1280) await page.keyboard.press('Escape')
    await expect(change).toBeVisible()
  }
})
