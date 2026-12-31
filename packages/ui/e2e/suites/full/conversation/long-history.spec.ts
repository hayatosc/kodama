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

test('A reload and a reconnection keep every message of a conversation longer than one delivery', async ({
  page,
  context,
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
  const oldest = await transcript
    .locator('[data-role="user"]')
    .first()
    .getAttribute('data-entry-key')
  const reading = transcript.locator(`[data-entry-key="${oldest}"]`)
  await reading.scrollIntoViewIfNeeded()
  await expect(sent(1)).toHaveCount(1)
  await page.waitForTimeout(500)
  await expect(reading).toBeInViewport()
  await expect(sent(1)).not.toBeInViewport()
  await sent(1).scrollIntoViewIfNeeded()
  await expect(sent(1).getByRole('button', { name: '全文を表示' })).toBeVisible()

  await page.getByRole('button', { name: '最新へ' }).click()
  await composer.fill(`Kept message ${KEPT_TURNS + 1}.`)
  await composer.press('Enter')
  await expect(transcript.getByText(`fake-answer[Kept message ${KEPT_TURNS + 1}.`)).toBeVisible()
  await waitIdle(page)
  await sent(1).scrollIntoViewIfNeeded()
  const first = await sent(1).elementHandle()
  const total = await transcript.locator('[data-role="user"]').count()
  const received = page.waitForResponse((response) =>
    new URL(response.url()).pathname.endsWith('/agentHistory'),
  )
  await context.setOffline(true)
  await expect(page.getByText('会話の更新が途切れています')).toBeVisible()
  await context.setOffline(false)
  await expect(page.getByText('会話の更新が途切れています')).toHaveCount(0)
  await received
  await page.waitForTimeout(500)
  expect(await first?.evaluate((element) => element.isConnected)).toBe(true)
  await expect(sent(1)).toBeInViewport()
  await expect(transcript.locator('[data-role="user"]')).toHaveCount(total)
})
