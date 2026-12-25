import { expect, test } from '@playwright/test'
import {
  ensureWorkspace,
  fakeState,
  userPillCount,
  waitHydrated,
  waitIdle,
  waitTranscriptLoaded,
} from '../../../support/boot.ts'

test('a message sent while the first settings read is pending is admitted once', async ({
  page,
}) => {
  await ensureWorkspace(page, 'sk-fake-e2e-key-0123456789')
  await waitIdle(page)
  const release = Promise.withResolvers<void>()
  const details = (url: URL) => url.pathname.endsWith('/agentDetails')
  const token = 'PENDING-SETTINGS-' + crypto.randomUUID()
  let waiting = false
  let admitted = 0
  page.on('request', (request) => {
    if (new URL(request.url()).pathname.endsWith('/sendInput')) admitted++
  })
  await page.route(details, async (route) => {
    waiting = true
    await release.promise
    await route.continue()
  })
  const composer = page.getByRole('textbox', { name: 'Kodamaにメッセージ' })
  try {
    await page.goto('/auth/mcp/result')
    await waitHydrated(page)
    await page.getByRole('link', { name: 'ワークスペースへ戻る' }).click()
    await waitTranscriptLoaded(page)
    await expect.poll(() => waiting).toBe(true)
    await composer.fill(token)
    await composer.press('Enter')
    await expect(page.locator('[data-role="outgoing"]').filter({ hasText: token })).toHaveCount(1)
    expect(await userPillCount(page, token)).toBe(0)
    await expect(composer).toHaveValue('')
    expect(admitted).toBe(0)
  } finally {
    release.resolve()
  }
  const transcript = page.getByRole('region', { name: '会話履歴' })
  await expect(transcript.getByText(`fake-answer[${token}]`)).toHaveCount(1, { timeout: 30_000 })
  await waitIdle(page)
  expect(admitted).toBe(1)
  expect(await userPillCount(page, token)).toBe(1)
  expect((await fakeState()).calls.filter((call) => call.lastUserText === token)).toHaveLength(1)
})
