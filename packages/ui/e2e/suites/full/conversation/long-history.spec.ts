import { expect, test } from '@playwright/test'
import {
  ensureWorkspace,
  fakeControl,
  waitIdle,
  waitTranscriptLoaded,
} from '../../../support/boot.ts'

const TURNS = 20
const KEPT_TURNS = 80

test('An activity opens its message before a long history has finished rendering', async ({
  page,
}) => {
  test.setTimeout(300_000)
  await page.addInitScript(() => {
    window.requestIdleCallback = () => 0
  })
  await ensureWorkspace(page, 'sk-fake-e2e-key-0123456789')
  await waitTranscriptLoaded(page)
  await waitIdle(page)
  await fakeControl({ delayMs: 0 })
  const composer = page.getByRole('textbox', { name: 'Kodamaにメッセージ', exact: true })
  const transcript = page.locator('[data-slot="transcript"]')
  for (let turn = 1; turn <= TURNS; turn++) {
    await composer.fill(`Long history ${turn}.`)
    await composer.press('Enter')
    await expect(transcript.getByText(`fake-answer[Long history ${turn}.`)).toBeVisible()
    await waitIdle(page)
  }

  await page.reload()
  await waitTranscriptLoaded(page)
  const first = transcript.locator('[data-role="user"]').filter({ hasText: 'Long history 1.' })
  await expect(
    transcript.locator('[data-role="user"]').filter({ hasText: `Long history ${TURNS}.` }),
  ).toBeVisible()
  await expect(first).toHaveCount(0)

  const activity = page.locator('[data-slot="activity-feed"]')
  await activity.getByRole('button', { name: /^ほか\d+件を表示$/ }).click()
  await activity.getByRole('button', { name: 'Long history 1.' }).first().click()
  await expect(first).toBeInViewport()
  await expect(first).toBeFocused()
})

test('A reload keeps every message of a conversation longer than one delivery', async ({
  page,
}) => {
  test.setTimeout(300_000)
  await ensureWorkspace(page, 'sk-fake-e2e-key-0123456789')
  await waitTranscriptLoaded(page)
  await waitIdle(page)
  await fakeControl({ delayMs: 0 })
  const composer = page.getByRole('textbox', { name: 'Kodamaにメッセージ', exact: true })
  const transcript = page.locator('[data-slot="transcript"]')
  const sent = (turn: number) =>
    transcript.locator('[data-role="user"]').filter({ hasText: `Kept message ${turn}.` })
  for (let turn = 1; turn <= KEPT_TURNS; turn++) {
    await composer.fill(`Kept message ${turn}.`)
    await composer.press('Enter')
    await expect(transcript.getByText(`fake-answer[Kept message ${turn}.`)).toBeVisible()
    await waitIdle(page)
  }

  await page.reload()
  await waitTranscriptLoaded(page)
  await expect(sent(KEPT_TURNS)).toBeInViewport()
  await expect(sent(KEPT_TURNS / 2)).toHaveCount(1)
  const more = transcript.getByRole('button', { name: 'さらに以前の会話を表示' })
  await more.scrollIntoViewIfNeeded()
  await expect(more).toBeInViewport()
  const oldest = await transcript
    .locator('[data-role="user"]')
    .first()
    .getAttribute('data-entry-key')
  const reading = transcript.locator(`[data-entry-key="${oldest}"]`)
  const top = async () => (await reading.boundingBox())?.y ?? Number.NaN
  const before = await top()
  await more.click()
  await expect(sent(1)).toHaveCount(1)
  await expect(more).toHaveCount(0)
  expect(Math.abs((await top()) - before)).toBeLessThan(60)
})
