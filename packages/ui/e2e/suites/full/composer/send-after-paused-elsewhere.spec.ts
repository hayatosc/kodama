import { expect, test } from '@playwright/test'
import { ensureWorkspace, waitIdle, waitTranscriptLoaded } from '../../../support/boot.ts'

test('Explains a send refused because another tab paused the agent', async ({ context }) => {
  test.setTimeout(300_000)
  const page = await context.newPage()
  await ensureWorkspace(page, 'sk-fake-e2e-key-0123456789')
  await waitTranscriptLoaded(page)
  await waitIdle(page)
  const composer = page.getByRole('textbox', { name: 'Kodamaにメッセージ', exact: true })
  await composer.fill('Sent after the pause')

  const other = await context.newPage()
  await other.goto('/')
  await other.getByRole('button', { name: '設定', exact: true }).click()
  await other
    .getByRole('navigation', { name: '設定の項目' })
    .getByRole('button', { name: 'エージェント', exact: true })
    .click()
  const row = other
    .getByRole('region', { name: 'エージェント一覧' })
    .getByRole('row')
    .filter({ hasText: 'Kodama' })
  await row.getByRole('button', { name: '一時停止', exact: true }).click()
  await other
    .getByRole('alertdialog')
    .getByRole('button', { name: '一時停止', exact: true })
    .click()
  await expect(other.getByText('Kodama を一時停止しました')).toBeVisible()

  try {
    await composer.press('Enter')
    await expect(page.getByText('エージェントが停止中か削除済みのため')).toBeVisible()
    await expect(page.getByText('一時停止中のため送信できません').first()).toBeVisible()
  } finally {
    await row.getByRole('button', { name: '再開', exact: true }).click()
    await expect(other.getByText('Kodama を再開しました')).toBeVisible()
  }
  await page.reload()
  await waitTranscriptLoaded(page)
  await page.getByRole('button', { name: '破棄', exact: true }).click()
  await expect(composer).toBeEnabled()
})
