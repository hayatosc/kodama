import { expect, test } from '@playwright/test'
import {
  ensureWorkspace,
  fakeControl,
  userPillCount,
  waitIdle,
  waitTranscriptLoaded,
} from '../../../support/boot.ts'

const PARTS = 7
const NOTICE = 'これまでの会話を整理しています'

test('A reply that waits for a summary says so and then arrives', async ({ page }) => {
  test.setTimeout(180_000)
  await ensureWorkspace(page, 'sk-fake-e2e-key-0123456789')
  await waitTranscriptLoaded(page)
  await waitIdle(page)
  await fakeControl({ reset: true })
  const composer = page.getByLabel(/にメッセージ/)
  const transcript = page.locator('[data-slot="transcript"]')
  try {
    for (let part = 1; part <= PARTS; part++) {
      const turn = `${part === PARTS ? '[e2e:full-context] ' : ''}資料その${part}`
      await composer.fill(`${turn} ${'長い資料です。'.repeat(2_000)}`)
      await composer.press('Enter')
      await expect(composer).toHaveValue('')
      await expect(transcript.getByText(`fake-answer[${turn}`)).toBeVisible()
      await waitIdle(page)
    }
    await fakeControl({ hold: true })
    await composer.fill('続きをお願い')
    await composer.press('Enter')
    await expect(transcript.getByText(NOTICE)).toBeVisible()
    await page.reload()
    await waitTranscriptLoaded(page)
    await expect(transcript.getByText(NOTICE)).toBeVisible()
    await fakeControl({ hold: false })
    await expect(transcript.getByText('fake-answer[続きをお願い]')).toBeVisible({
      timeout: 60_000,
    })
    await waitIdle(page)
    await expect(transcript.getByText(NOTICE)).toHaveCount(0)
    expect(await userPillCount(page, '続きをお願い')).toBe(1)
    await expect(transcript.getByText('資料その1').first()).toBeAttached()
    await page.reload()
    await waitTranscriptLoaded(page)
    await expect(transcript.getByText('資料その1').first()).toBeAttached()
    expect(await userPillCount(page, '資料その1')).toBe(1)
    await expect(transcript.getByText('fake-answer[続きをお願い]')).toBeInViewport()
  } finally {
    await fakeControl({ reset: true }).catch(() => {})
  }
})
