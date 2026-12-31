import { expect, test } from '@playwright/test'
import {
  ensureWorkspace,
  fakeControl,
  waitIdle,
  waitTranscriptLoaded,
} from '../../../support/boot.ts'

test('Pausing from the sidebar asks only when a reply would be lost, and the composer resumes', async ({
  page,
}) => {
  test.setTimeout(300_000)
  await ensureWorkspace(page, 'sk-fake-e2e-key-0123456789')
  await waitTranscriptLoaded(page)
  await waitIdle(page)
  const choose = async (action: string) => {
    await page.getByRole('button', { name: 'Kodama の操作', exact: true }).click()
    await page.getByRole('menuitem', { name: action, exact: true }).click()
  }

  await choose('一時停止')
  await expect(page.getByText('Kodama を一時停止しました')).toBeVisible()
  await expect(page.getByRole('alertdialog')).toHaveCount(0)
  await choose('再開')
  await expect(page.getByText('Kodama を再開しました')).toBeVisible()

  const composer = page.getByRole('textbox', { name: 'Kodamaにメッセージ', exact: true })
  await composer.fill('Written before the pause')
  await choose('一時停止')
  await expect(page.getByText('一時停止中のため送信できません')).toBeVisible()
  await page
    .locator('[data-slot="composer"]')
    .getByRole('button', { name: '再開', exact: true })
    .click()
  await expect(composer).toBeFocused()
  await expect(composer).toHaveValue('Written before the pause')
  await expect(page.getByText('一時停止中のため送信できません')).toHaveCount(0)

  try {
    await fakeControl({ delayMs: 20_000 })
    await composer.fill('Still answering')
    await composer.press('Enter')
    await expect(page.getByRole('button', { name: '停止', exact: true })).toBeVisible()
    await choose('一時停止')
    const dialog = page.getByRole('alertdialog')
    await expect(dialog).toContainText('Kodama を一時停止しますか？')
    await dialog.getByRole('button', { name: 'キャンセル', exact: true }).click()
  } finally {
    await fakeControl({ delayMs: 0 })
  }
  await waitIdle(page)
})
