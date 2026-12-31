import { expect, test } from '@playwright/test'
import {
  ensureWorkspace,
  waitHydrated,
  waitIdle,
  waitTranscriptLoaded,
} from '../../../support/boot.ts'

const KEY = 'sk-fake-e2e-key-0123456789'

for (const [name, viewport] of [
  ['desktop', { width: 1280, height: 800 }],
  ['phone', { width: 390, height: 844 }],
] as const) {
  test(`the server renders the conversation at its latest message on a ${name}`, async ({
    browser,
    page,
  }) => {
    await ensureWorkspace(page, KEY)
    await waitTranscriptLoaded(page)
    await waitIdle(page)
    const token = `SSR-${crypto.randomUUID()}`
    const composer = page.getByRole('textbox', { name: 'Kodamaにメッセージ' })
    await composer.fill(`**${token}**${'\n\nline'.repeat(60)}`)
    await composer.press('Enter')
    const reply = '[data-role="assistant"] strong'
    await expect(page.locator(reply, { hasText: token })).toBeAttached({ timeout: 30_000 })
    await waitIdle(page)

    const context = await browser.newContext({ javaScriptEnabled: false, viewport })
    try {
      const html = await context.newPage()
      await expect(page).toHaveURL(/\/agents\//)
      for (const url of [page.url(), '/']) {
        const sent = html.locator(reply, { hasText: token })
        await expect(async () => {
          const response = await html.goto(url)
          expect(response?.headers()['cache-control']).toBe('private, no-store')
          expect(await sent.count(), 'read within the render budget').toBe(1)
        }).toPass({ timeout: 30_000 })
        await expect(sent).toBeVisible()
        await expect(html.locator('[data-role="assistant"] p').last()).toBeInViewport()
        await expect(html.getByRole('navigation', { name: 'エージェント' })).toBeVisible({
          visible: name === 'desktop',
        })
      }
    } finally {
      await context.close()
    }
  })
}

test('a server-rendered conversation counts as loaded once the live history arrives', async ({
  page,
}) => {
  await ensureWorkspace(page, KEY)
  await waitTranscriptLoaded(page)
  const release = Promise.withResolvers<void>()
  await page.route('**/api/events*', async (route) => {
    await release.promise
    await route.continue()
  })
  const transcript = page.locator('[data-slot="transcript"]')
  await expect(async () => {
    await page.reload()
    await waitHydrated(page)
    const rendered = await transcript.locator('[data-role="assistant"]').count()
    expect(rendered, 'read before the stream deadline').toBeGreaterThan(0)
  }).toPass({ timeout: 60_000 })
  const latest = transcript.locator('[data-role="assistant"]').last()
  await expect(latest).toBeInViewport()
  await expect(transcript).toHaveAttribute('data-loaded', 'false')
  release.resolve()
  await waitTranscriptLoaded(page)
})

test('an approval requested while another agent is open is there on return', async ({
  browser,
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 })
  await ensureWorkspace(page, KEY)
  await waitTranscriptLoaded(page)
  await waitIdle(page)
  const agents = page.getByRole('navigation', { name: 'エージェント' }).getByRole('link')
  await agents.filter({ hasText: 'メモ鳥' }).click()
  await expect(page.getByRole('main', { name: 'メモ鳥 との会話' })).toBeVisible()

  const slug = `return-${crypto.randomUUID().slice(0, 8)}`
  const context = await browser.newContext()
  try {
    const other = await context.newPage()
    await ensureWorkspace(other, KEY)
    await waitTranscriptLoaded(other)
    const composer = other.getByRole('textbox', { name: 'Kodamaにメッセージ' })
    await composer.fill(`[e2e:create] Return | ${slug}`)
    await composer.press('Enter')
    const requested = other.locator('[data-slot="approval-request"]').filter({ hasText: slug })
    await expect(requested).toBeVisible({ timeout: 30_000 })

    await agents.filter({ hasText: 'メイン' }).click()
    const card = page.locator('[data-slot="approval-request"]').filter({ hasText: slug })
    await expect(card).toBeVisible({ timeout: 5_000 })
    await card.getByRole('button', { name: '拒否', exact: true }).click()
    await expect(card).toBeHidden()
    await waitIdle(page)
  } finally {
    await context.close()
  }
})

test('a button pressed before the page starts up takes effect once it does', async ({ page }) => {
  await ensureWorkspace(page, KEY)
  const release = Promise.withResolvers<void>()
  await page.route('**/*', async (route) => {
    if (route.request().resourceType() === 'script') await release.promise
    await route.continue()
  })
  await page.reload({ waitUntil: 'commit' })
  await page.getByRole('button', { name: '設定', exact: true }).click()
  const settings = page.getByRole('navigation', { name: '設定の項目' })
  await expect(settings).toBeHidden()
  release.resolve()
  await expect(settings).toBeVisible({ timeout: 60_000 })
})
