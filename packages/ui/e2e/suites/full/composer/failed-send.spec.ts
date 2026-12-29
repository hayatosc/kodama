import { expect, test } from '@playwright/test'
import {
  ensureWorkspace,
  userPillCount,
  waitIdle,
  waitTranscriptLoaded,
} from '../../../support/boot.ts'

test('a failed send is told once, with its reason, until it is sent again', async ({ page }) => {
  await ensureWorkspace(page, 'sk-fake-e2e-key-0123456789')
  await waitTranscriptLoaded(page)
  await waitIdle(page)
  const composer = page.getByLabel(/にメッセージ/)
  const row = page
    .getByRole('region', { name: '送信に失敗したメッセージ' })
    .getByRole('listitem')
    .filter({ hasText: 'FAILS_ONCE' })
  await page.route('**/sendInput', (route) => route.abort(), { times: 2 })
  await composer.fill('FAILS_ONCE')
  await composer.press('Enter')
  await expect(row.getByRole('alert')).not.toBeEmpty()
  const reason = await row.getByRole('alert').innerText()
  await expect(page.getByText('FAILS_ONCE')).toHaveCount(1)
  await expect(page.getByText(reason)).toHaveCount(1)
  await expect(page.getByText('送信に失敗しました')).toHaveCount(1)

  await row.getByRole('button', { name: '再送' }).click()
  await expect(row.getByRole('button', { name: '再送', exact: true })).toBeEnabled()
  await expect(row.getByRole('alert')).toHaveText(reason)
  await page.reload()
  await waitTranscriptLoaded(page)
  await expect(row.getByRole('alert')).toHaveText(reason)

  await row.getByRole('button', { name: '再送' }).click()
  await expect.poll(() => userPillCount(page, 'FAILS_ONCE')).toBe(1)
  await expect(row).toHaveCount(0)
})
