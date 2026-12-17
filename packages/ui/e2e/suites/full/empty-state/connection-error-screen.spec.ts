import { expect, test, type Page } from '@playwright/test'
import {
  ensureWorkspace,
  fakeControl,
  namedComposerVisible,
  waitIdle,
  waitTranscriptLoaded,
} from '../../../support/boot.ts'

const AGENTS_PORT = process.env.KODAMA_E2E_AGENTS_PORT ?? '5190'

test.describe.serial('§3 Empty state and §4 Agent list', () => {
  let page: Page
  const pageErrors: string[] = []

  test.beforeAll(async ({ browser }) => {
    test.setTimeout(600_000)
    page = await browser.newPage()
    page.on('pageerror', (error) => {
      pageErrors.push(String(error))
    })
    await ensureWorkspace(page, 'sk-fake-e2e-key-0123456789')
    await waitTranscriptLoaded(page)
    await waitIdle(page)
    await fakeControl({ delayMs: 0 })
  })

  test.afterAll(async () => {
    await page.close()
  })

  test.fixme('Connection-error screen appears only when the registry is unreachable', async () => {
    try {
      await page.route(`**127.0.0.1:${AGENTS_PORT}/**`, (route) => route.abort())
      await page.goto('/')
      await expect(page.getByText('エージェントに接続できません')).toBeVisible()
      await expect(page.getByText(/AGENT_SERVICE/)).toBeVisible()
      await expect(page.getByRole('button', { name: '再試行' })).toBeVisible()

      await page.unrouteAll({ behavior: 'wait' })
      await page.getByRole('button', { name: '再試行' }).click()
      await expect
        .poll(async () => namedComposerVisible(page), { timeout: 60_000, intervals: [500] })
        .toBe(true)
      await waitTranscriptLoaded(page)
      await expect(page.getByText('エージェントに接続できません')).toHaveCount(0)

      expect(pageErrors).toEqual([])
    } finally {
      await page.unrouteAll({ behavior: 'wait' }).catch(() => {})
      await fakeControl({ delayMs: 0 }).catch(() => {})
    }
  })
})
