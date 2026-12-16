/**
 * Connection-error screen (§3) when the registry is unreachable — blocked-technique.
 *
 * Generator discovery (browser network/performance log on the seeded stack): no
 * browser-visible request ever reaches the agents Worker. Every resource is on the
 * UI origin (full suite: port 5177); the list of requests
 * excluding the UI origin is empty. The workspace reads are SvelteKit remote
 * functions (src/pages/workspace/api/workspace.remote.ts) that run inside the UI
 * dev server and call AgentService through the server-side AGENT_SERVICE service
 * binding (Miniflare registry), server-side proxied — the agents port
 * (process.env.KODAMA_E2E_AGENTS_PORT; full suite 5190) is never
 * contacted from the browser context. Aborting browser requests to that port
 * therefore matches nothing, and aborting the UI origin itself would break the
 * page load rather than reproduce the registry-unreachable screen
 * (エージェントに接続できません, rendered when the server-side workspace query
 * errors). Per the blocked-technique rule this scenario is test.fixme()
 * rather than a fake pass; unblocking requires a harness that can kill or
 * misbind the AGENT_SERVICE binding server-side. Standalone boot pattern kept
 * for when it is unblocked.
 *
 * @module
 */
import { expect, test, type Page } from '@playwright/test'
import {
  ensureWorkspace,
  fakeControl,
  namedComposerVisible,
  waitIdle,
  waitTranscriptLoaded,
} from '../../boot.ts'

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
      // 1. Fresh seeded stack page. Intercept and abort requests to the agents Worker
      // (agents port from KODAMA_E2E_AGENTS_PORT, 5190 in the full suite)
      // before first load, then goto /. Blocked: no browser-visible request reaches
      // that port — the UI remote calls are server-side proxied through the
      // AGENT_SERVICE binding, so route interception cannot reproduce this screen.
      await page.route(`**127.0.0.1:${AGENTS_PORT}/**`, (route) => route.abort())
      await page.goto('/')
      await expect(page.getByText('エージェントに接続できません')).toBeVisible()
      await expect(page.getByText(/AGENT_SERVICE/)).toBeVisible()
      await expect(page.getByRole('button', { name: '再試行' })).toBeVisible()

      // 2. Restore routing, click 再試行, poll for named composer.
      await page.unrouteAll({ behavior: 'wait' })
      await page.getByRole('button', { name: '再試行' }).click()
      await expect
        .poll(async () => namedComposerVisible(page), { timeout: 60_000, intervals: [500] })
        .toBe(true)
      await waitTranscriptLoaded(page)
      await expect(page.getByText('エージェントに接続できません')).toHaveCount(0)

      // 3. Check failure conditions: auto-retry loops without user action, 再試行 is
      // absent, or the error screen appears while routing is healthy (§10.2) — the
      // healthy-boot assertions in beforeAll plus the step 1 surface above cover
      // these once unblocked; today the test stays fixme (blocked-technique).
      expect(pageErrors).toEqual([])
    } finally {
      await page.unrouteAll({ behavior: 'wait' }).catch(() => {})
      await fakeControl({ delayMs: 0 }).catch(() => {})
    }
  })
})
