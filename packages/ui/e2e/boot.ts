/**
 * Shared setup for the browser end-to-end journeys: reach the fresh-installation empty state,
 * register a provider credential through the settings screen, and create the first agent.
 * The dev servers are started in registration order by `serve-stack.ts`, so a plain goto must
 * resolve the workspace directly; a connection-error screen here is a failure, not a retry loop.
 *
 * @module
 */
import { readFileSync, statSync } from 'node:fs'
import { expect, type Page } from '@playwright/test'

const DEBUG = !!process.env.KODAMA_E2E_DEBUG
const FAKE_PORT = process.env.KODAMA_E2E_FAKE_PORT ?? '4010'

/** The isolated dev-registry instance for kodama-agents, for DEBUG dumps. */
export function registryInfo(): string {
  const registryPath = process.env.MINIFLARE_REGISTRY_PATH ?? process.env.WRANGLER_REGISTRY_PATH
  if (!registryPath) return 'none'
  const path = `${registryPath}/kodama-agents`
  try {
    const parsed: unknown = JSON.parse(readFileSync(path, 'utf8'))
    const instance =
      typeof parsed === 'object' && parsed !== null && 'instanceId' in parsed
        ? String(parsed.instanceId).slice(0, 8)
        : '?'
    return `${instance} age=${Math.round((Date.now() - statSync(path).mtimeMs) / 1000)}s`
  } catch {
    return 'none'
  }
}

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

/**
 * Reach a usable workspace on a possibly already-seeded installation: an empty installation gets
 * the credential registered and the first agent created; a seeded one is used as it is.
 */
export async function ensureWorkspace(page: Page, secret: string): Promise<void> {
  await page.goto('/')
  let state: string = 'waiting'
  await expect
    .poll(
      async () => {
        if (
          await page
            .getByText('エージェントはまだいません')
            .isVisible()
            .catch(() => false)
        ) {
          state = 'empty'
          return true
        }
        if (await namedComposerVisible(page)) {
          state = 'ready'
          return true
        }
        return false
      },
      { timeout: 180_000, intervals: [1_000] },
    )
    .toBe(true)
  if (state === 'empty') {
    await registerCredential(page, secret)
    await createFirstAgent(page)
  }
  if (DEBUG) console.log(`[boot] state=${state} registry=${registryInfo()}`)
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
  userTexts: string[]
  /** Tool names offered in the request (curator detection evidence for memory fixtures). */
  toolNames: string[]
  /** Tool-result rounds already in the request (0 for a fresh turn). */
  step: number
  /** 'text' | 'tool' | 'failed401' | '' while started. */
  kind: string
  /** 'started' | 'completed' | 'failed401' | 'aborted' */
  status: string
  aborted: boolean
  startedAt: number
  endedAt: number | null
}

/** The fake provider's control and call state. */
export interface FakeState {
  delayMs: number
  hold: boolean
  failNext401: number
  /** Gap between streamed chunks for [e2e:stream] responses (draft-state tests). */
  chunkDelayMs: number
  calls: FakeCall[]
}

/** Adjust the fake provider's latency/hold/failure script (fake mode only; see `fake-provider.ts`). */
export async function fakeControl(control: {
  delayMs?: number
  hold?: boolean
  failNext401?: number
  chunkDelayMs?: number
  reset?: boolean
}): Promise<void> {
  const res = await fetch(`http://127.0.0.1:${FAKE_PORT}/__control`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(control),
  })
  if (!res.ok) throw new Error(`fakeControl failed: HTTP ${res.status}`)
}

/**
 * Dispatch the agents Worker's scheduled() handler on demand via the Miniflare Local
 * Explorer route (serve-stack spawns `vp dev` subprocesses, so no programmatic handle
 * crosses to the test process; the plugin enables unsafeTriggerHandlers + the explorer
 * by default). Used by the consolidation scenario (109) to fire the daily cron once.
 * Node-side fetch only — never from the browser context.
 */
export async function dispatchScheduled(cron: string, scheduledTimeMs: number): Promise<unknown> {
  const port = process.env.KODAMA_E2E_AGENTS_PORT ?? '5190'
  const res = await fetch(
    `http://127.0.0.1:${port}/cdn-cgi/local/explorer/api/local/scheduled?worker=kodama-agents`,
    {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ cron, scheduled_time: scheduledTimeMs }),
    },
  )
  const text = await res.text()
  if (!res.ok)
    throw new Error(`dispatchScheduled failed: HTTP ${res.status}: ${text.slice(0, 300)}`)
  const parsed: unknown = JSON.parse(text || '{}')
  return parsed
}

/**
 * Advance the agents Worker's dev clock by writing the offset trigger file the
 * clock-restart serve-stack watcher consumes (see serve-stack.ts): only the agents
 * subtree respawns with the new offset; persisted state carries over. Resolves once
 * the agents port answers again and the registry entry is newer than the trigger.
 */
export async function advanceServerClock(offsetMs: number): Promise<void> {
  const stateRoot = process.env.KODAMA_E2E_STATE_ROOT
  if (!stateRoot) throw new Error('advanceServerClock: KODAMA_E2E_STATE_ROOT is not set')
  const agentsPort = process.env.KODAMA_E2E_AGENTS_PORT ?? '5190'
  const registryPath = process.env.MINIFLARE_REGISTRY_PATH ?? process.env.WRANGLER_REGISTRY_PATH
  const triggerPath = `${stateRoot}/clock-offset`
  const { mkdirSync, writeFileSync, statSync } = await import('node:fs')
  mkdirSync(stateRoot, { recursive: true })
  writeFileSync(triggerPath, String(offsetMs))
  const writtenAt = Date.now()
  const deadline = Date.now() + 180_000
  for (;;) {
    let registryFresh = false
    if (registryPath) {
      try {
        registryFresh = statSync(`${registryPath}/kodama-agents`).mtimeMs > writtenAt
      } catch {
        registryFresh = false
      }
    }
    let portAnswers = false
    try {
      portAnswers =
        (
          await fetch(`http://127.0.0.1:${agentsPort}/`, {
            signal: AbortSignal.timeout(2_000),
          })
        ).status >= 0
    } catch {
      portAnswers = false
    }
    if (registryFresh && portAnswers) return
    if (Date.now() > deadline) {
      throw new Error(
        `advanceServerClock: agents did not restart with offset ${String(offsetMs)} within 180s ` +
          `(registryFresh=${String(registryFresh)}, portAnswers=${String(portAnswers)})`,
      )
    }
    await new Promise((resolve) => setTimeout(resolve, 500))
  }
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
  const hold = 'hold' in parsed ? parsed.hold : undefined
  const failNext401 = 'failNext401' in parsed ? parsed.failNext401 : undefined
  const chunkDelayMsRaw = 'chunkDelayMs' in parsed ? parsed.chunkDelayMs : undefined
  const chunkDelayMs = chunkDelayMsRaw === undefined ? 0 : chunkDelayMsRaw
  const rawCalls = 'calls' in parsed ? parsed.calls : undefined
  if (
    typeof delayMs !== 'number' ||
    typeof hold !== 'boolean' ||
    typeof failNext401 !== 'number' ||
    typeof chunkDelayMs !== 'number' ||
    !Array.isArray(rawCalls)
  ) {
    throw new Error('fakeState: malformed response')
  }
  const calls: FakeCall[] = []
  for (const call of rawCalls) {
    if (typeof call !== 'object' || call === null) throw new Error('fakeState: malformed call')
    const id = 'id' in call ? call.id : undefined
    const lastUserText = 'lastUserText' in call ? call.lastUserText : undefined
    const userTexts = 'userTexts' in call ? call.userTexts : undefined
    const toolNames = 'toolNames' in call ? call.toolNames : undefined
    const step = 'step' in call ? call.step : undefined
    const kind = 'kind' in call ? call.kind : undefined
    const status = 'status' in call ? call.status : undefined
    const aborted = 'aborted' in call ? call.aborted : undefined
    const startedAt = 'startedAt' in call ? call.startedAt : undefined
    const endedAt = 'endedAt' in call ? call.endedAt : undefined
    if (
      typeof id !== 'number' ||
      typeof lastUserText !== 'string' ||
      !Array.isArray(userTexts) ||
      userTexts.some((text) => typeof text !== 'string') ||
      !Array.isArray(toolNames) ||
      toolNames.some((name) => typeof name !== 'string') ||
      typeof step !== 'number' ||
      typeof kind !== 'string' ||
      typeof status !== 'string' ||
      typeof aborted !== 'boolean' ||
      typeof startedAt !== 'number' ||
      (endedAt !== null && typeof endedAt !== 'number')
    ) {
      throw new Error('fakeState: malformed call')
    }
    calls.push({
      id,
      lastUserText,
      userTexts,
      toolNames,
      step,
      kind,
      status,
      aborted,
      startedAt,
      endedAt,
    })
  }
  return { delayMs, hold, failNext401, chunkDelayMs, calls }
}
