import { expect, test } from '@playwright/test'
import {
  advanceServerClock,
  ensureWorkspace,
  fakeControl,
  fakeState,
  waitIdle,
  waitTranscriptLoaded,
} from '../../support/boot.ts'

const PAST_RETENTION_MS = 31 * 24 * 60 * 60 * 1000

test('retrying a stopped message asks for its expired attachment again', async ({ page }) => {
  test.setTimeout(900_000)
  await ensureWorkspace(page, 'sk-fake-e2e-key-0123456789')
  await waitTranscriptLoaded(page)
  await waitIdle(page)
  const field = page.getByLabel(/にメッセージ/)
  const file = {
    name: 'expired.txt',
    mimeType: 'text/plain',
    buffer: Buffer.from('RESELECTED_BODY'),
  }
  await fakeControl({ delayMs: 15_000 })
  try {
    await field.fill('期限切れの添付')
    await page.locator('[data-slot="composer"] input[type="file"]').setInputFiles(file)
    await field.press('Enter')
    await expect
      .poll(async () =>
        (await fakeState()).calls.some((call) => call.lastUserText.includes('期限切れの添付')),
      )
      .toBe(true)
    await page.getByRole('button', { name: '停止', exact: true }).click()
  } finally {
    await fakeControl({ delayMs: 0 })
  }
  const retry = page.getByRole('button', { name: '再試行', exact: true })
  await expect(retry).toBeVisible()
  const failed = page.getByRole('region', { name: '送信に失敗したメッセージ' })
  try {
    await advanceServerClock(PAST_RETENTION_MS)
    await page.reload()
    await waitTranscriptLoaded(page)
    await retry.click()
    await expect(failed).toContainText('expired.txtを再選択してください')
    await expect(
      page.getByText('添付ファイルの保存期限が切れたか、削除されています。'),
    ).toBeVisible()
  } finally {
    await advanceServerClock(0)
  }

  await page.reload()
  await waitTranscriptLoaded(page)
  const calls = (await fakeState()).calls.length
  const picker = page.waitForEvent('filechooser')
  await failed.getByRole('button', { name: 'ファイルを再選択' }).click()
  await (await picker).setFiles(file)
  await failed.getByRole('button', { name: '再送', exact: true }).click()
  await expect(failed).toHaveCount(0)
  await expect
    .poll(async () =>
      (await fakeState()).calls
        .slice(calls)
        .some((call) => call.lastUserText.includes('RESELECTED_BODY')),
    )
    .toBe(true)
  await waitIdle(page)
})
