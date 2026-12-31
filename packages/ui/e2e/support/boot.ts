import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { expect, type Page } from '@playwright/test'

const DEBUG = !!process.env.KODAMA_E2E_DEBUG
const FAKE_PORT = process.env.KODAMA_E2E_FAKE_PORT ?? '4010'

export async function readableAgentId(page: Page, displayName: string): Promise<string> {
  const response = await page.request.get('/api/diagnostics')
  expect(response.ok()).toBe(true)
  const agents: unknown = await response.json()
  if (!Array.isArray(agents)) throw new Error('Invalid agent list')
  const matches = agents.filter(
    (row: unknown) =>
      typeof row === 'object' &&
      row !== null &&
      'displayName' in row &&
      row.displayName === displayName,
  )
  expect(matches).toHaveLength(1)
  const agent: unknown = matches[0]
  if (
    typeof agent !== 'object' ||
    !agent ||
    !('agentId' in agent) ||
    typeof agent.agentId !== 'string'
  )
    throw new Error('Expected a unique readable agent')
  expect(agent).not.toHaveProperty('slug')
  return agent.agentId
}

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

export async function waitHydrated(page: Page): Promise<void> {
  await expect(page.locator('link[rel="stylesheet"][media="all"]')).toBeAttached({
    timeout: 60_000,
  })
}

export async function waitTranscriptLoaded(page: Page): Promise<void> {
  await waitHydrated(page)
  await expect(page.locator('[data-slot="transcript"][data-loaded="true"]')).toBeAttached({
    timeout: 60_000,
  })
}

export async function gotoEmptyState(page: Page): Promise<void> {
  await page.goto('/')
  await expect(page.getByText('エージェントはまだいません')).toBeVisible({ timeout: 120_000 })
  await expect(
    page.getByText('プロバイダーを接続すると、最初のエージェントを作成できます。'),
  ).toBeVisible()
  await waitHydrated(page)
}

export async function registerCredential(page: Page, secret: string): Promise<void> {
  const openOpenaiDetail = async (): Promise<void> => {
    await page
      .getByRole('article', { name: 'OpenAI', exact: true })
      .getByRole('button', { name: 'OpenAI の設定', exact: true })
      .click()
    await expect(page.getByRole('heading', { name: 'API キー' })).toBeVisible()
  }

  await page.getByRole('button', { name: '認証情報を登録' }).click()
  await expect(page.getByText('まだ接続されていません')).toBeVisible()
  await openOpenaiDetail()
  const search = page.getByRole('button', { name: /検索用モデル/ })
  await expect(search).toBeVisible()
  await search.click()
  const option = page.getByRole('option').filter({ hasNotText: 'エージェントのモデル' }).first()
  await expect(option).toBeVisible()
  const name = (await option.innerText()).replace('（選択中）', '').trim()
  await option.click()
  await expect(search).toBeEnabled()
  await expect(search).toContainText(name)
  await page.keyboard.press('Escape')
  await expect(page.getByRole('dialog')).toBeHidden()
  await page.reload()
  await expect(page.getByText('エージェントはまだいません')).toBeVisible({ timeout: 120_000 })
  await waitHydrated(page)
  await page.getByRole('button', { name: '認証情報を登録' }).click()
  await expect(page.getByText('まだ接続されていません')).toBeVisible()
  await openOpenaiDetail()
  await expect(page.getByRole('button', { name: /検索用モデル/ })).toContainText(name)
  await expect(page.locator('input[name="provider"]')).toHaveValue('openai')
  await page.locator('input[name="secret"]').fill(secret)
  await expect(page.getByRole('button', { name: '登録', exact: true })).toBeEnabled()
  await page.getByRole('button', { name: '登録', exact: true }).click()
  await expect(page.getByText('認証情報を登録しました')).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(page.getByRole('button', { name: '最初のエージェントを作成' })).toBeVisible()
}

export async function createFirstAgent(page: Page): Promise<void> {
  await page.getByRole('button', { name: '最初のエージェントを作成' }).click()
  await expect
    .poll(async () => namedComposerVisible(page), { timeout: 120_000, intervals: [500] })
    .toBe(true)
}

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
  await waitHydrated(page)
  if (state === 'empty') {
    await registerCredential(page, secret)
    await createFirstAgent(page)
  }
  if (DEBUG) console.log(`[boot] state=${state} registry=${registryInfo()}`)
}

export async function isRunning(page: Page): Promise<boolean> {
  return page.evaluate(() => {
    const visible = (el: Element) => el instanceof HTMLElement && el.offsetWidth > 0
    const stop = [...document.querySelectorAll('button[aria-label="停止"]')].some(visible)
    const badge = [...document.querySelectorAll('[data-status="running"]')].some(visible)
    return stop || badge
  })
}

export async function waitIdle(page: Page, timeout = 120_000): Promise<void> {
  await expect.poll(async () => isRunning(page), { timeout, intervals: [250] }).toBe(false)
}

export async function expectCreateAgentDecision(page: Page, request: string): Promise<void> {
  const transcript = page.locator('[data-slot="transcript"]')
  const decisions = async () => {
    const text = (await transcript.textContent()) ?? ''
    const index = text.indexOf(request)
    if (index < 0) return 0
    return text.slice(index).split('fake-answer[[Event source=approval (create_agent)]').length - 1
  }
  await expect.poll(decisions, { timeout: 60_000, intervals: [250] }).toBe(1)
  await waitIdle(page)
  expect(await decisions()).toBe(1)
}

export async function userPillCount(page: Page, marker: string): Promise<number> {
  return page.evaluate((m) => {
    const standalone = new RegExp(`(?<![0-9a-zA-Z-])${m}(?![0-9])`)
    return [...document.querySelectorAll('[data-role="user"]')].filter((el) =>
      standalone.test(el.textContent ?? ''),
    ).length
  }, marker)
}

export interface FakeCall {
  id: number
  scheduledTaskId?: string
  lastUserText: string
  userTexts: string[]
  toolNames: string[]
  step: number
  kind: string
  status: string
  aborted: boolean
  startedAt: number
  endedAt: number | null
}

export interface FakeState {
  delayMs: number
  hold: boolean
  failNext401: number
  chunkDelayMs: number
  selectorPrimary: string | null
  selectorOptional: string | null
  optionalDecline: boolean
  calls: FakeCall[]
}

export async function fakeControl(control: {
  delayMs?: number
  hold?: boolean
  failNext401?: number
  missingModel?: boolean
  chunkDelayMs?: number
  selectorPrimary?: string | null
  selectorOptional?: string | null
  optionalDecline?: boolean
  handoffWorkspaceId?: string | null
  handoffSecondWorkspaceId?: string | null
  handoffNewName?: string | null
  reset?: boolean
}): Promise<void> {
  const res = await fetch(`http://127.0.0.1:${FAKE_PORT}/__control`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(control),
  })
  if (!res.ok) throw new Error(`fakeControl failed: HTTP ${res.status}`)
}

export async function dispatchConsolidation() {
  const root = process.env.KODAMA_E2E_STATE_ROOT
  if (!root) throw new Error('KODAMA_E2E_STATE_ROOT is not set')
  // Consolidation advances a persistent cutoff and deduplicates jobs by UTC day.
  const checkpoint = `${root}/last-consolidation`
  const previous = new Date(existsSync(checkpoint) ? Number(readFileSync(checkpoint, 'utf8')) : 0)
  const scheduledTime = Math.max(Date.now() + 1, previous.setUTCHours(24, 0, 0, 1))
  const port = process.env.KODAMA_E2E_AGENTS_PORT ?? '5190'
  const res = await fetch(
    `http://127.0.0.1:${port}/cdn-cgi/local/explorer/api/local/scheduled?worker=kodama-agents`,
    {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ cron: '17 3 * * *', scheduled_time: scheduledTime }),
    },
  )
  const text = await res.text()
  if (!res.ok)
    throw new Error(`dispatchConsolidation failed: HTTP ${res.status}: ${text.slice(0, 300)}`)
  const response: unknown = JSON.parse(text)
  expect(response).toMatchObject({ success: true, result: { outcome: 'ok' } })
  writeFileSync(checkpoint, String(scheduledTime))
  return { scheduledTime, response }
}

export async function advanceServerClock(offsetMs: number): Promise<void> {
  const stateRoot = process.env.KODAMA_E2E_STATE_ROOT
  if (!stateRoot) throw new Error('advanceServerClock: KODAMA_E2E_STATE_ROOT is not set')
  const agentsPort = process.env.KODAMA_E2E_AGENTS_PORT ?? '5190'
  const registryPath = process.env.MINIFLARE_REGISTRY_PATH ?? process.env.WRANGLER_REGISTRY_PATH
  const triggerPath = `${stateRoot}/clock-offset`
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
  const selectorPrimaryRaw = 'selectorPrimary' in parsed ? parsed.selectorPrimary : undefined
  const selectorPrimary = typeof selectorPrimaryRaw === 'string' ? selectorPrimaryRaw : null
  const selectorOptionalRaw = 'selectorOptional' in parsed ? parsed.selectorOptional : undefined
  const selectorOptional = typeof selectorOptionalRaw === 'string' ? selectorOptionalRaw : null
  const optionalDeclineRaw = 'optionalDecline' in parsed ? parsed.optionalDecline : undefined
  const optionalDecline = optionalDeclineRaw === true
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
    const scheduledTaskId = 'scheduledTaskId' in call ? call.scheduledTaskId : undefined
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
      ...(typeof scheduledTaskId === 'string' && { scheduledTaskId }),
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
  return {
    delayMs,
    hold,
    failNext401,
    chunkDelayMs,
    selectorPrimary,
    selectorOptional,
    optionalDecline,
    calls,
  }
}

export async function reservationId(message: string): Promise<string> {
  const { calls } = await fakeState()
  return (
    calls.findLast((call) => call.lastUserText === message && call.scheduledTaskId)
      ?.scheduledTaskId ?? ''
  )
}

export async function createAgent(page: Page, name: string): Promise<void> {
  await page.getByRole('button', { name: '新しいエージェントを作成' }).click()
  await page
    .locator('[data-slot="dropdown-menu-item"]:visible', { hasText: '名前を付けて作成' })
    .click()
  const dialog = page.getByRole('dialog', { name: '新しいエージェントを作成' })
  await expect(dialog).toBeVisible()
  await dialog.getByLabel('名前').fill(name)
  await dialog.getByRole('button', { name: '作成', exact: true }).click()
  await expect(dialog).toBeHidden({ timeout: 60_000 })
  await expect(page.getByRole('heading', { name, level: 1 })).toBeVisible({ timeout: 60_000 })
}

export async function createWorkspace(
  page: Page,
  name: string,
  members: readonly string[],
  instructions?: string,
): Promise<void> {
  await page.getByRole('button', { name: 'ワークスペースを作成' }).click()
  const dialog = page.getByRole('dialog', { name: 'ワークスペースを作成' })
  await expect(dialog).toBeVisible()
  await dialog.getByLabel('名前').fill(name)
  if (instructions !== undefined) await dialog.getByLabel('指示（任意）').fill(instructions)
  for (const member of members) {
    await dialog.locator('label', { hasText: member }).locator('input[type="checkbox"]').check()
  }
  await dialog.getByRole('button', { name: '作成', exact: true }).click()
  await expect(dialog).toBeHidden({ timeout: 60_000 })
  await expect(page.getByRole('heading', { name, level: 1 })).toBeVisible({ timeout: 60_000 })
}
