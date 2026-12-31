import { expect, test } from '@playwright/test'
import {
  createAgent,
  createWorkspace,
  ensureWorkspace,
  fakeControl,
  waitIdle,
  waitTranscriptLoaded,
} from '../../support/boot.ts'

test.afterEach(async () => {
  await fakeControl({ missingModel: false })
})

test('a reply that needs another model opens the list of models', async ({ page }) => {
  test.setTimeout(240_000)
  await page.setViewportSize({ width: 1440, height: 800 })
  await ensureWorkspace(page, 'sk-fake-e2e-key-0123456789')
  await waitTranscriptLoaded(page)
  await waitIdle(page)
  await fakeControl({ missingModel: true })
  const composer = page.getByLabel(/にメッセージ/)
  await composer.fill('こんにちは')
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

  await page.setViewportSize({ width: 1440, height: 800 })
  await createAgent(page, 'research')
  await createWorkspace(page, '相談室', ['research'])
  const room = page.url()
  await page.getByRole('textbox', { name: 'メッセージ', exact: true }).fill('調べてください')
  await page.getByRole('button', { name: '送信', exact: true }).click()
  for (const width of [1440, 1100, 390]) {
    await page.setViewportSize({ width, height: 800 })
    await change.click()
    await expect(page).toHaveURL(/\/agents\//)
    await expect(search).toBeFocused()
    await page.goBack()
    await expect(page).toHaveURL(room)
  }
})
