/**
 * Shared setup for the browser end-to-end installation journey: reach the fresh-installation
 * empty state, register a provider credential through the settings screen, create the first
 * agent, and read the fake provider's request log. The dev servers are started in registration
 * order by `serve-stack.ts`, so a plain goto must resolve the workspace directly.
 *
 * @module
 */
import { expect, type Page } from '@playwright/test'

const FAKE_PORT = process.env.KODAMA_E2E_FAKE_PORT ?? '4010'

/** Whether the composer for a named agent (not the loading placeholder composer) is visible. */
export async function namedComposerVisible(page: Page): Promise<boolean> {
  return page.evaluate(() =>
    [...document.querySelectorAll('textarea[data-agent-name]')].some(
      (el) =>
        el instanceof HTMLElement &&
        el.offsetWidth > 0 &&
        (el.getAttribute('data-agent-name') ?? '') !== '',
    ),
  )
}

/**
 * Wait until the transcript has applied its first snapshot. The composer can be enabled while
 * the transcript is still loading, so post-navigation assertions wait on this signal instead
 * of racing the subscription fold.
 */
export async function waitTranscriptLoaded(page: Page): Promise<void> {
  // Attached, not visible: an empty conversation's transcript has zero height.
  await expect(page.locator('[data-slot="transcript"][data-loaded="true"]')).toBeAttached({
    timeout: 60_000,
  })
}

/** Open the workspace and expect the fresh-installation empty state. */
export async function gotoEmptyState(page: Page): Promise<void> {
  await page.goto('/')
  await expect(page.getByText('エージェントはまだいません')).toBeVisible({ timeout: 120_000 })
  await expect(
    page.getByText('openai の認証情報を登録すると、最初のエージェントを作成できます。'),
  ).toBeVisible()
}

/** Register `secret` for the default provider through the settings screen's credential form. */
export async function registerCredential(page: Page, secret: string): Promise<void> {
  await page.getByRole('button', { name: '認証情報を登録' }).click()
  await expect(page.getByText('API キーを登録')).toBeVisible()
  // Fill only once the credential list has loaded; filling earlier races the panel re-render.
  await expect(page.getByText('まだ登録されていません。')).toBeVisible()
  await expect(page.locator('input[name="provider"]')).toHaveValue('openai')
  await page.locator('input[name="secret"]').fill(secret)
  await expect(page.getByRole('button', { name: '登録', exact: true })).toBeEnabled()
  await page.getByRole('button', { name: '登録', exact: true }).click()
  await expect(page.getByText('認証情報を登録しました')).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(page.getByRole('button', { name: '最初のエージェントを作成' })).toBeVisible()
}

/**
 * Create the first (seed) agent from the empty state and wait for its named composer. The
 * loading workspace also renders an unnamed composer, so visibility alone is not proof the
 * seed landed.
 */
export async function createFirstAgent(page: Page): Promise<void> {
  await page.getByRole('button', { name: '最初のエージェントを作成' }).click()
  await expect
    .poll(async () => namedComposerVisible(page), { timeout: 120_000, intervals: [500] })
    .toBe(true)
}

/** Whether a run is visibly in progress: the stop button or a running status badge is shown. */
export async function isRunning(page: Page): Promise<boolean> {
  return page.evaluate(() => {
    const visible = (el: Element) => el instanceof HTMLElement && el.offsetWidth > 0
    const stop = [...document.querySelectorAll('button[aria-label="停止"]')].some(visible)
    const badge = [...document.querySelectorAll('[data-status="running"]')].some(visible)
    return stop || badge
  })
}

/** Wait until no run is in progress, up to `timeout` ms. */
export async function waitIdle(page: Page, timeout = 120_000): Promise<void> {
  await expect.poll(async () => isRunning(page), { timeout, intervals: [250] }).toBe(false)
}

/**
 * Count transcript user pills carrying `marker` as a standalone token (queue-UI mentions do not
 * count, and `m1` must not match `m10`).
 */
export async function userPillCount(page: Page, marker: string): Promise<number> {
  return page.evaluate((m) => {
    const standalone = new RegExp(`(?<![0-9a-zA-Z-])${m}(?![0-9])`)
    return [...document.querySelectorAll('[data-role="user"]')].filter((el) =>
      standalone.test(el.textContent ?? ''),
    ).length
  }, marker)
}

/** One request the fake provider received. */
export interface FakeCall {
  id: number
  lastUserText: string
  /** 'started' | 'completed' | 'failed401' | 'aborted' */
  status: string
  aborted: boolean
}

/** The fake provider's control and call state. */
export interface FakeState {
  delayMs: number
  failNext401: number
  calls: FakeCall[]
}

/** Adjust the fake provider's latency/failure script (fake mode only; see `fake-provider.ts`). */
export async function fakeControl(control: {
  delayMs?: number
  failNext401?: number
  reset?: boolean
}): Promise<void> {
  const res = await fetch(`http://127.0.0.1:${FAKE_PORT}/__control`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(control),
  })
  if (!res.ok) throw new Error(`fakeControl failed: HTTP ${res.status}`)
}

/** Read the fake provider's received-request log (fake mode only). */
export async function fakeState(): Promise<FakeState> {
  const res = await fetch(`http://127.0.0.1:${FAKE_PORT}/__state`)
  if (!res.ok) throw new Error(`fakeState failed: HTTP ${res.status}`)
  const parsed: unknown = await res.json()
  if (typeof parsed !== 'object' || parsed === null) {
    throw new Error('fakeState: malformed response')
  }
  const delayMs = 'delayMs' in parsed ? parsed.delayMs : undefined
  const failNext401 = 'failNext401' in parsed ? parsed.failNext401 : undefined
  const rawCalls = 'calls' in parsed ? parsed.calls : undefined
  if (typeof delayMs !== 'number' || typeof failNext401 !== 'number' || !Array.isArray(rawCalls)) {
    throw new Error('fakeState: malformed response')
  }
  const calls: FakeCall[] = []
  for (const call of rawCalls) {
    if (typeof call !== 'object' || call === null) throw new Error('fakeState: malformed call')
    const id = 'id' in call ? call.id : undefined
    const lastUserText = 'lastUserText' in call ? call.lastUserText : undefined
    const status = 'status' in call ? call.status : undefined
    const aborted = 'aborted' in call ? call.aborted : undefined
    if (
      typeof id !== 'number' ||
      typeof lastUserText !== 'string' ||
      typeof status !== 'string' ||
      typeof aborted !== 'boolean'
    ) {
      throw new Error('fakeState: malformed call')
    }
    calls.push({ id, lastUserText, status, aborted })
  }
  return { delayMs, failNext401, calls }
}
