import { expect, test } from '@playwright/test'
import { ensureWorkspace, waitTranscriptLoaded } from '../../../support/boot.ts'

test('closing settings twice in a row stays on the conversation', async ({ page }) => {
  await page.addInitScript(() => {
    const supports = CSS.supports.bind(CSS)
    CSS.supports = (...args: [string, string?]) =>
      args[0] !== 'overlay' &&
      (args[1] === undefined ? supports(args[0]) : supports(args[0], args[1]))
  })
  await ensureWorkspace(page, 'sk-fake-e2e-key-0123456789')
  await waitTranscriptLoaded(page)
  await expect(page).toHaveURL(/\/agents\/[\w-]{22}$/)
  const conversation = page.url()
  await page.getByRole('button', { name: '設定', exact: true }).first().click()
  const settings = page.getByRole('dialog', { name: '設定' })
  await expect(settings).toBeVisible()
  await settings.evaluate((dialog) => {
    if (!(dialog instanceof HTMLDialogElement)) throw new Error('Expected a native dialog')
    dialog.requestClose()
    dialog.requestClose()
  })
  await expect(settings).toBeHidden()
  await expect(page.getByLabel(/にメッセージ/)).toBeVisible()
  expect(page.url()).toBe(conversation)
})
