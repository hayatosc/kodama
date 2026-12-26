import { expect, test } from '@playwright/test'
import {
  ensureWorkspace,
  fakeControl,
  waitIdle,
  waitTranscriptLoaded,
} from '../../../support/boot.ts'

const TURNS = 24
const TALL_TURNS = 3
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
    await composer.fill(
      `Long history ${turn}.${turn <= TALL_TURNS ? '\nMore detail.'.repeat(180) : ''}`,
    )
    await composer.press('Enter')
    await expect(transcript.getByText(`fake-answer[Long history ${turn}.`)).toBeVisible()
    await waitIdle(page)
  }

  const { promise: gate, resolve: applyFormatting } = Promise.withResolvers<void>()
  await page.route(/\/Streamdown\.svelte/, async (route) => {
    await gate
    await route.continue()
  })
  await page.reload()
  await waitTranscriptLoaded(page)
  const hidden = transcript
    .locator('[data-role="user"]')
    .filter({ hasText: `Long history ${TALL_TURNS}.` })
  await expect(
    transcript.locator('[data-role="user"]').filter({ hasText: `Long history ${TURNS}.` }),
  ).toBeVisible()
  await expect(hidden).toHaveCount(0)

  const activity = page.locator('[data-slot="activity-feed"]')
  await activity.getByRole('button', { name: /^ほか\d+件を表示$/ }).click()
  await activity
    .getByRole('button', { name: `Long history ${TALL_TURNS}.` })
    .first()
    .click()
  await expect(hidden).toBeFocused()
  const content = () =>
    page
      .getByRole('region')
      .filter({ has: transcript })
      .last()
      .evaluate((region) => region.scrollHeight)
  const unformatted = await content()
  applyFormatting()
  await expect.poll(content).toBeLessThan(unformatted)
  await page.waitForTimeout(300)
  await expect(hidden).toBeInViewport()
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
    await composer.fill(
      `Kept message ${turn}.${turn <= TALL_TURNS ? '\nMore detail.'.repeat(180) : ''}`,
    )
    await composer.press('Enter')
    await expect(transcript.getByText(`fake-answer[Kept message ${turn}.`)).toBeVisible()
    await waitIdle(page)
  }

  await page.reload()
  await waitTranscriptLoaded(page)
  await expect(sent(KEPT_TURNS)).toBeInViewport()
  await expect(sent(KEPT_TURNS / 2)).toHaveCount(1)
  const activity = page.locator('[data-slot="activity-feed"]')
  await activity.getByRole('button', { name: /^ほか\d+件を表示$/ }).click()
  await activity
    .getByRole('button', { name: `Kept message ${KEPT_TURNS / 2}.` })
    .first()
    .click()
  await expect(sent(KEPT_TURNS / 2)).toBeInViewport()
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
  await expect(sent(1).getByRole('button', { name: '全文を表示' })).toBeVisible()
  expect(Math.abs((await top()) - before)).toBeLessThan(2)
})
