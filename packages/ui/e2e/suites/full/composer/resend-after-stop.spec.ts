import { expect, test } from '@playwright/test'
import {
  ensureWorkspace,
  fakeControl,
  fakeState,
  isRunning,
  userPillCount,
  waitIdle,
  waitTranscriptLoaded,
} from '../../../support/boot.ts'

test('resending a message that Stop withdrew after a reload delivers it once', async ({ page }) => {
  await ensureWorkspace(page, 'sk-fake-e2e-key-0123456789')
  await waitTranscriptLoaded(page)
  await waitIdle(page)
  const composer = page.getByLabel(/にメッセージ/)
  await fakeControl({ hold: true })
  try {
    await composer.fill('BEFORE_STOP')
    await composer.press('Enter')
    await expect.poll(() => isRunning(page)).toBe(true)

    const admitted = Promise.withResolvers<void>()
    await page.route(
      '**/sendInput',
      async (route) => {
        await route.fetch()
        admitted.resolve()
      },
      { times: 1 },
    )
    await composer.fill('WITHDRAWN')
    await composer.press('Tab')
    await admitted.promise
    await page.reload()
    await waitTranscriptLoaded(page)
    const row = page
      .getByRole('region', { name: '送信に失敗したメッセージ' })
      .getByRole('listitem')
      .filter({ hasText: 'WITHDRAWN' })
    await expect(row).toBeVisible()
    await page.getByRole('button', { name: '停止' }).click()
    await waitIdle(page)
    await fakeControl({ hold: false })

    await row.getByRole('button', { name: '再送' }).click()
    await expect.poll(() => userPillCount(page, 'WITHDRAWN')).toBe(1)
    await expect(row).toHaveCount(0)
    await waitIdle(page)
    const { calls } = await fakeState()
    expect(calls.filter((call) => call.lastUserText === 'WITHDRAWN')).toHaveLength(1)
  } finally {
    await fakeControl({ hold: false })
  }
})

for (const [kind, key] of [
  ['steer', 'Enter'],
  ['follow-up', 'Tab'],
] as const)
  test(`a ${kind} that Stop withdraws from the queue can be resent`, async ({ page }) => {
    await ensureWorkspace(page, 'sk-fake-e2e-key-0123456789')
    await waitTranscriptLoaded(page)
    await waitIdle(page)
    const marker = `QUEUED_${key}`
    const composer = page.getByLabel(/にメッセージ/)
    await fakeControl({ hold: true })
    try {
      await composer.fill('BEFORE_STEER')
      await composer.press('Enter')
      await expect.poll(() => isRunning(page)).toBe(true)
      const accepted = page.waitForResponse('**/sendInput')
      await composer.fill(marker)
      await composer.press(key)
      await accepted
      await expect(page.locator('[aria-label="送信前のメッセージ"]')).toContainText(marker)
      await page.getByRole('button', { name: '停止' }).click()
      await waitIdle(page)
      await fakeControl({ hold: false })

      const row = page
        .getByRole('region', { name: '送信に失敗したメッセージ' })
        .getByRole('listitem')
        .filter({ hasText: marker })
      await expect(row).toContainText('読まれる前に取り消されました')
      await row.getByRole('button', { name: '再送' }).click()
      await expect.poll(() => userPillCount(page, marker)).toBe(1)
      await expect(row).toHaveCount(0)
      await waitIdle(page)
      const { calls } = await fakeState()
      expect(calls.filter((call) => call.lastUserText === marker)).toHaveLength(1)
    } finally {
      await fakeControl({ hold: false })
    }
  })

test('a withdrawn message stays resendable when the withdrawal lookup fails', async ({ page }) => {
  await ensureWorkspace(page, 'sk-fake-e2e-key-0123456789')
  await waitTranscriptLoaded(page)
  await waitIdle(page)
  const composer = page.getByLabel(/にメッセージ/)
  await fakeControl({ hold: true })
  try {
    await composer.fill('BEFORE_FAILED_LOOKUP')
    await composer.press('Enter')
    await expect.poll(() => isRunning(page)).toBe(true)
    const accepted = page.waitForResponse('**/sendInput')
    await composer.fill('FAILED_LOOKUP')
    await composer.press('Enter')
    await accepted
    await page.route('**/wasWithdrawn', (route) => route.abort())
    await page.getByRole('button', { name: '停止' }).click()
    await waitIdle(page)
    await fakeControl({ hold: false })

    const row = page
      .getByRole('region', { name: '送信に失敗したメッセージ' })
      .getByRole('listitem')
      .filter({ hasText: 'FAILED_LOOKUP' })
    await expect(row).toBeVisible()
    await page.unroute('**/wasWithdrawn')
    await row.getByRole('button', { name: '再送' }).click()
    await expect.poll(() => userPillCount(page, 'FAILED_LOOKUP')).toBe(1)
    await expect(row).toHaveCount(0)
    await waitIdle(page)
    const { calls } = await fakeState()
    expect(calls.filter((call) => call.lastUserText === 'FAILED_LOOKUP')).toHaveLength(1)
  } finally {
    await fakeControl({ hold: false })
  }
})

test('Stop during a resend withdraws it instead of letting it run afterwards', async ({ page }) => {
  await ensureWorkspace(page, 'sk-fake-e2e-key-0123456789')
  await waitTranscriptLoaded(page)
  await waitIdle(page)
  const composer = page.getByLabel(/にメッセージ/)
  const stop = page.getByRole('button', { name: '停止' })
  const lookup = Promise.withResolvers<void>()
  await fakeControl({ hold: true })
  try {
    await composer.fill('FIRST_RUN')
    await composer.press('Enter')
    await expect.poll(() => isRunning(page)).toBe(true)
    const accepted = page.waitForResponse('**/sendInput')
    await composer.fill('STOPPED_RESEND')
    await composer.press('Enter')
    await accepted
    await stop.click()
    await waitIdle(page)
    const row = page
      .getByRole('region', { name: '送信に失敗したメッセージ' })
      .getByRole('listitem')
      .filter({ hasText: 'STOPPED_RESEND' })
    await expect(row).toBeVisible()

    await composer.fill('SECOND_RUN')
    await composer.press('Enter')
    await expect.poll(() => isRunning(page)).toBe(true)
    await page.route('**/wasWithdrawn', async (route) => {
      await lookup.promise
      await route.continue()
    })
    const looking = page.waitForRequest('**/wasWithdrawn')
    await row.getByRole('button', { name: '再送' }).click()
    await looking
    const resent = page.waitForResponse('**/sendInput')
    await stop.click()
    lookup.resolve()
    await resent
    await waitIdle(page)
    await expect(row.getByRole('button', { name: '再送', exact: true })).toBeEnabled()
    expect(await userPillCount(page, 'STOPPED_RESEND')).toBe(0)
    const { calls } = await fakeState()
    expect(calls.filter((call) => call.lastUserText === 'STOPPED_RESEND')).toHaveLength(0)
  } finally {
    lookup.resolve()
    await fakeControl({ hold: false })
  }
})

test('a steer withdrawn while the event stream is cut can be resent after it reconnects', async ({
  page,
}) => {
  await page.addInitScript(() => {
    const NativeSource = window.EventSource
    let cut = false
    window.addEventListener('cut-events', () => (cut = true))
    window.EventSource = class extends NativeSource {
      constructor(url: string | URL, init?: EventSourceInit) {
        super(url, init)
        cut = false
        this.addEventListener('agent', (event) => {
          if (cut) event.stopImmediatePropagation()
        })
      }
    }
  })
  await ensureWorkspace(page, 'sk-fake-e2e-key-0123456789')
  await waitTranscriptLoaded(page)
  await waitIdle(page)
  const composer = page.getByLabel(/にメッセージ/)
  await fakeControl({ hold: true })
  try {
    await composer.fill('BEFORE_CUT')
    await composer.press('Enter')
    await expect.poll(() => isRunning(page)).toBe(true)
    await page.evaluate(() => window.dispatchEvent(new Event('cut-events')))
    const accepted = page.waitForResponse('**/sendInput')
    await composer.fill('CUT_STEER')
    await composer.press('Enter')
    await accepted
    const reconnected = page.waitForRequest((request) => request.url().endsWith('/api/events'))
    await page.getByRole('button', { name: '停止' }).click()
    await reconnected
    await waitIdle(page)
    await fakeControl({ hold: false })

    const row = page
      .getByRole('region', { name: '送信に失敗したメッセージ' })
      .getByRole('listitem')
      .filter({ hasText: 'CUT_STEER' })
    await row.getByRole('button', { name: '再送' }).click()
    await expect.poll(() => userPillCount(page, 'CUT_STEER')).toBe(1)
    await expect(row).toHaveCount(0)
    await waitIdle(page)
    const { calls } = await fakeState()
    expect(calls.filter((call) => call.lastUserText === 'CUT_STEER')).toHaveLength(1)
  } finally {
    await fakeControl({ hold: false })
  }
})
