import { expect, test } from '@playwright/test'
import {
  ensureWorkspace,
  fakeState,
  userPillCount,
  waitIdle,
  waitTranscriptLoaded,
} from '../../boot.ts'

test('an accepted message on a silent stream recovers without resubmission', async ({ page }) => {
  await ensureWorkspace(page, 'sk-fake-e2e-key-0123456789')
  await waitTranscriptLoaded(page)
  await waitIdle(page)
  // Keep the first connection open after its snapshot, but suppress every later agent frame.
  await page.addInitScript(() => {
    const NativeSource = window.EventSource
    let first = true
    window.EventSource = class extends NativeSource {
      constructor(url: string | URL, init?: EventSourceInit) {
        super(url, init)
        if (!first) return
        first = false
        let loaded = false
        this.addEventListener('agent', (event) => {
          if (loaded) event.stopImmediatePropagation()
          loaded = true
        })
      }
    }
  })
  let sends = 0
  let streams = 0
  page.on('request', (request) => {
    const path = new URL(request.url()).pathname
    if (path.endsWith('/sendInput')) sends++
    if (path === '/api/events') streams++
  })
  await page.reload()
  await waitTranscriptLoaded(page)
  const marker = 'SILENTSTREAMTOKEN'
  const composer = page.getByRole('textbox', { name: 'Kodamaにメッセージ' })
  await composer.fill(marker)
  await composer.press('Enter')
  await expect.poll(() => sends).toBe(1)
  await composer.fill('unsent draft')
  await expect.poll(() => streams, { timeout: 12_000 }).toBe(2)
  await expect.poll(() => userPillCount(page, marker), { timeout: 30_000 }).toBe(1)
  await expect(
    page.locator('[data-slot="transcript"]').getByText(/fake-answer\[SILENTSTREAMTOKEN/),
  ).toHaveCount(1)
  await waitIdle(page)
  await expect(composer).toHaveValue('unsent draft')
  expect(sends).toBe(1)
  expect((await fakeState()).calls.filter((call) => call.lastUserText === marker)).toHaveLength(1)
})
