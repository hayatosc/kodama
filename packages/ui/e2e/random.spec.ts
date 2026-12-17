/**
 * Browser end-to-end chaos: seeded random journeys through the real UI against the real agents
 * Worker. Model calls go to the local fake provider by default (deterministic latency/failure
 * control, CI-safe), or to the real OpenAI API when `KODAMA_E2E_OPENAI_KEY` is set. Operations
 * mix chat sends (plain, markdown, multiline, long), steer/follow-up sends while running, stop,
 * pause/resume from settings, page reloads, settings/profile tours, and viewport changes; in
 * fake mode each send first sets a PRNG-drawn provider delay so running-state branches are
 * actually exercised. After every operation the journey asserts the properties that must hold
 * for every sequence — no page errors, the composer state matches the lifecycle, no
 * connection-error screen — and stops at the first violation, printing the seed and operation
 * history. At the end every placed marker must have been received by the provider and answered
 * with an echo of it (fake mode), every sent marker must be in history exactly once
 * (queued-but-unplaced input withdrawn by stop/pause excepted), and no provider error may be
 * surfaced. `KODAMA_E2E_SEEDS` / `KODAMA_E2E_OPS` select seeds and journey lengths; this file
 * boots its own fresh installation (its own stack state), so single-file runs match full runs.
 *
 * @module
 */
import { expect, test, type Page } from '@playwright/test'
import {
  ensureWorkspace,
  fakeControl,
  fakeState,
  isRunning,
  namedComposerVisible,
  registryInfo,
  userPillCount,
  waitIdle,
  waitTranscriptLoaded,
} from './boot.ts'

const REAL_KEY = process.env.KODAMA_E2E_OPENAI_KEY
const DEBUG = !!process.env.KODAMA_E2E_DEBUG

/** Seeds from `KODAMA_E2E_SEEDS` (comma-separated) or the defaults. */
function envSeeds(raw: string | undefined): number[] {
  if (!raw) return [20261210, 777, 31337]
  const parsed = raw
    .split(',')
    .map((part) => Number(part.trim()))
    .filter((value) => Number.isFinite(value))
  return parsed.length > 0 ? parsed : [20261210, 777, 31337]
}

const SEEDS = envSeeds(process.env.KODAMA_E2E_SEEDS)
const OPS_PER_SEED = (() => {
  const parsed = Number(process.env.KODAMA_E2E_OPS)
  return Number.isFinite(parsed) && parsed > 0 ? Math.floor(parsed) : 10
})()
const DELAYS = [0, 0, 900, 2_000, 3_000]

/** Deterministic PRNG (mulberry32): one seed always draws the same operation sequence. */
function mulberry32(seed: number): () => number {
  let state = seed >>> 0
  return () => {
    state = (state + 0x6d2b79f5) >>> 0
    let t = state
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

type Intent = 'fresh' | 'steer' | 'followUp'

interface Sent {
  marker: string
  plain: boolean
  intent: Intent
  /** Sent while a run was in progress, so it queued behind that run (steer/follow-up). */
  queuedWhileRunning: boolean
  /** Its user pill is in the transcript (placed), as opposed to only in the composer queue. */
  placed: boolean
  /** A completed provider call echoed this marker (fake mode). */
  answered: boolean
  /** Its turn was stopped/paused before answering, so no echo is expected. */
  interrupted: boolean
}

/** Running-state operations by client intent, plus fake-call-classified counts, across seeds. */
const runningOps = {
  steer: 0,
  followUp: 0,
  stopWhileRunning: 0,
  classifiedSteer: 0,
  classifiedFollowUp: 0,
}

/** The aggregate running-state assertion only applies to the default seed set. */
const IS_DEFAULT_RUN = !process.env.KODAMA_E2E_SEEDS && !process.env.KODAMA_E2E_OPS

test.describe.serial('ランダムな操作列でも壊れないこと', () => {
  let page: Page
  let pageErrors: string[] = []
  let consoleErrors: string[] = []

  test.beforeAll(async ({ browser }) => {
    test.setTimeout(900_000)
    page = await browser.newPage()
    page.on('pageerror', (error) => pageErrors.push(String(error).slice(0, 300)))
    page.on('console', (message) => {
      if (message.type() === 'error') consoleErrors.push(message.text().slice(0, 300))
    })
    await ensureWorkspace(page, REAL_KEY ?? 'sk-fake-e2e-key-0123456789')
  })

  test.afterAll(async () => {
    await page.close()
  })

  for (const seed of SEEDS) {
    test(`seed ${seed}: ランダム操作列の不変条件`, async () => {
      test.setTimeout(600_000)
      pageErrors = []
      consoleErrors = []
      if (!REAL_KEY) await fakeControl({ reset: true })
      const rand = mulberry32(seed)
      const history: string[] = []
      const violations: string[] = []
      const sent: Sent[] = []
      let paused = false
      let counter = 0
      const log = (entry: string) => {
        history.push(entry)
        if (DEBUG) console.log(`[seed ${seed}] ${entry}`)
      }
      const fail = (message: string) => violations.push(message)

      const makeMessage = (): { content: string; marker: string; plain: boolean } => {
        counter += 1
        const marker = `e2e-${seed}-m${counter}`
        const roll = rand()
        if (roll < 0.45) return { content: marker, marker, plain: true }
        if (roll < 0.65)
          return { content: `**${marker}** と \`code\` を含む文`, marker, plain: false }
        if (roll < 0.8) return { content: `${marker}\n2行目です`, marker, plain: false }
        if (roll < 0.9) return { content: `${marker} ${'あ'.repeat(180)}`, marker, plain: false }
        return { content: `${marker}: 1+1を答えて`, marker, plain: false }
      }

      const composer = () => page.getByLabel(/にメッセージ/)

      /** Refresh answered flags from the fake provider's call log (fake mode only). */
      const refreshAnswered = async (): Promise<void> => {
        if (REAL_KEY) return
        const calls = (await fakeState().catch(() => null))?.calls ?? []
        for (const entry of sent) {
          if (
            calls.some(
              (call) =>
                call.status === 'completed' &&
                call.userTexts.some((text) => text.includes(entry.marker)),
            )
          ) {
            entry.answered = true
          }
        }
      }

      /** Placed-but-unanswered turns interrupted by stop/pause legitimately never echo. */
      const markInterrupted = async (): Promise<void> => {
        for (const entry of sent) {
          if (!entry.placed && (await userPillCount(page, entry.marker)) >= 1) {
            entry.placed = true
          }
        }
        await refreshAnswered()
        for (const entry of sent) {
          if (entry.placed && !entry.answered) entry.interrupted = true
        }
      }

      /** Queued-but-unplaced input is withdrawn by stop/pause; placed input stays in history. */
      const dropWithdrawn = () => {
        for (let i = sent.length - 1; i >= 0; i -= 1) {
          const entry = sent[i]
          if (entry && !entry.placed && entry.queuedWhileRunning) sent.splice(i, 1)
        }
      }

      const checkInvariants = async (where: string): Promise<void> => {
        for (const entry of sent) {
          if (!entry.placed && (await userPillCount(page, entry.marker)) >= 1) {
            entry.placed = true
          }
        }
        await refreshAnswered()
        if (pageErrors.length > 0) fail(`${where}: page errors: ${pageErrors.join(' | ')}`)
        // Lifecycle changes reach the composer through the subscription stream, so allow a
        // short settle window instead of judging the first paint after the toggle.
        const usable = await expect
          .poll(
            async () =>
              paused
                ? page
                    .getByText('一時停止中のため送信できません')
                    .isVisible()
                    .catch(() => false)
                : composer()
                    .isVisible()
                    .catch(() => false),
            { timeout: 10_000, intervals: [250] },
          )
          .toBe(true)
          .then(() => true)
          .catch(() => false)
        if (!usable) {
          fail(
            paused
              ? `${where}: paused but composer refusal text is not visible`
              : `${where}: active but composer is not visible`,
          )
        }
        const body = await page.evaluate(() => document.body.innerText)
        if (body.includes('エージェントに接続できません')) fail(`${where}: connection error shown`)
        if (DEBUG && !paused && !body.includes('にメッセージ')) {
          console.log(
            `[seed ${seed}] ${where} body: ${body.slice(0, 400).replaceAll('\n', ' | ')} registry=${registryInfo()}`,
          )
        }
      }

      const send = async (): Promise<void> => {
        const { content, marker, plain } = makeMessage()
        if (paused) {
          log(`send-while-paused ${marker}`)
          await expect(page.getByText('一時停止中のため送信できません')).toBeVisible()
          return
        }
        if (!REAL_KEY) {
          const delay = DELAYS[Math.floor(rand() * DELAYS.length)] ?? 0
          await fakeControl({ delayMs: delay })
          log(`delay=${delay}`)
        }
        await composer().fill(content)
        const running = await isRunning(page)
        let queuedWhileRunning = running
        let intent: Intent = 'fresh'
        if (running && rand() < 0.5) {
          log(`send-tab ${marker}`)
          await composer().press('Tab')
          // Tab queues only while the run is still going; if it just finished, the keypress
          // moved focus instead. Fall back to the send button rather than losing the message.
          if ((await composer().inputValue()) !== '') {
            log(`send-tab-fallback ${marker}`)
            await page.getByRole('button', { name: '送信' }).click()
            queuedWhileRunning = false
          } else {
            runningOps.followUp += 1
            intent = 'followUp'
          }
        } else if (running) {
          log(`send-enter-steer ${marker}`)
          runningOps.steer += 1
          intent = 'steer'
          await composer().press('Enter')
        } else {
          log(`send-click ${marker}`)
          await page.getByRole('button', { name: '送信' }).click()
        }
        if ((await composer().inputValue()) !== '') {
          fail(`message was not submitted: ${marker}`)
          return
        }
        sent.push({
          marker,
          plain,
          intent,
          queuedWhileRunning,
          placed: false,
          answered: false,
          interrupted: false,
        })
        const appeared = await page
          .getByText(marker)
          .first()
          .waitFor({ state: 'visible', timeout: 15_000 })
          .then(() => true)
          .catch(() => false)
        if (!appeared) fail(`sent marker never appeared: ${marker}`)
      }

      /**
       * Deterministic steer/follow-up exercise (fake mode): a tool turn held open by fake
       * latency, a steer queued into it, and a follow-up queued behind it. Classification by
       * the fake's call log then proves steer joined the tool turn and follow-up started the
       * next run, per the contract in docs/agents.md.
       */
      const toolSteer = async (): Promise<void> => {
        log('tool-steer')
        await fakeControl({ delayMs: 2_500 })
        counter += 1
        const markerA = `e2e-${seed}-m${counter}`
        await composer().fill(`[e2e:tool] ${markerA} 現在時刻を調べて`)
        await page.getByRole('button', { name: '送信' }).click()
        sent.push({
          marker: markerA,
          plain: false,
          intent: 'fresh',
          queuedWhileRunning: false,
          placed: false,
          answered: false,
          interrupted: false,
        })
        await page
          .getByText(markerA)
          .first()
          .waitFor({ state: 'visible', timeout: 15_000 })
          .catch(() => fail(`tool marker never appeared: ${markerA}`))
        const runningNow = await expect
          .poll(async () => isRunning(page), { timeout: 15_000, intervals: [250] })
          .toBe(true)
          .then(() => true)
          .catch(() => false)
        if (!runningNow) fail('tool turn was not running for the steer/follow-up sends')

        counter += 1
        const markerB = `e2e-${seed}-m${counter}`
        await composer().fill(markerB)
        log(`send-enter-steer ${markerB}`)
        runningOps.steer += 1
        await composer().press('Enter')
        if ((await composer().inputValue()) === '') {
          sent.push({
            marker: markerB,
            plain: true,
            intent: 'steer',
            queuedWhileRunning: true,
            placed: false,
            answered: false,
            interrupted: false,
          })
        } else {
          fail(`steer message not submitted: ${markerB}`)
        }

        counter += 1
        const markerC = `e2e-${seed}-m${counter}`
        await composer().fill(markerC)
        log(`send-tab ${markerC}`)
        await composer().press('Tab')
        if ((await composer().inputValue()) !== '') {
          log(`send-tab-fallback ${markerC}`)
          await page.getByRole('button', { name: '送信' }).click()
          sent.push({
            marker: markerC,
            plain: true,
            intent: 'fresh',
            queuedWhileRunning: false,
            placed: false,
            answered: false,
            interrupted: false,
          })
        } else {
          runningOps.followUp += 1
          sent.push({
            marker: markerC,
            plain: true,
            intent: 'followUp',
            queuedWhileRunning: true,
            placed: false,
            answered: false,
            interrupted: false,
          })
        }
        await fakeControl({ delayMs: 0 })
        // Let the tool turn and both queued messages drain before the stop exercise, so the
        // stop below only ever interrupts its own fresh turn.
        await waitIdle(page, 30_000).catch(() => fail('tool-steer drain never went idle'))

        // Deterministic stop-while-running: a slow fresh turn stopped mid-flight.
        counter += 1
        const markerD = `e2e-${seed}-m${counter}`
        await fakeControl({ delayMs: 3_000 })
        const queuedD = await isRunning(page)
        await composer().fill(markerD)
        await page.getByRole('button', { name: '送信' }).click()
        sent.push({
          marker: markerD,
          plain: true,
          intent: 'fresh',
          queuedWhileRunning: queuedD,
          placed: false,
          answered: false,
          interrupted: false,
        })
        await page
          .getByText(markerD)
          .first()
          .waitFor({ state: 'visible', timeout: 15_000 })
          .catch(() => fail(`stop-exercise marker never appeared: ${markerD}`))
        const runningD = await expect
          .poll(async () => isRunning(page), { timeout: 15_000, intervals: [250] })
          .toBe(true)
          .then(() => true)
          .catch(() => false)
        if (runningD) {
          log('stop-while-running')
          runningOps.stopWhileRunning += 1
          await markInterrupted()
          await page.getByRole('button', { name: '停止' }).click()
          dropWithdrawn()
        } else {
          fail('stop-exercise turn never ran')
        }
        await fakeControl({ delayMs: 0 })
      }

      const settle = async (where: string, timeout = 45_000): Promise<void> => {
        try {
          await waitIdle(page, timeout)
        } catch {
          fail(`${where}: agent never went idle`)
        }
      }

      const togglePause = async (): Promise<void> => {
        await page.getByRole('button', { name: '設定' }).first().click()
        if (!paused) {
          log('pause')
          await page.getByRole('button', { name: '一時停止', exact: true }).first().click()
          const dialog = page.getByRole('alertdialog')
          await markInterrupted()
          await dialog.getByRole('button', { name: '一時停止', exact: true }).click()
          await expect(page.getByText(/を一時停止しました/)).toBeVisible()
          paused = true
          dropWithdrawn()
        } else {
          log('resume')
          await page.getByRole('button', { name: '再開', exact: true }).first().click()
          await expect(page.getByText(/を再開しました/)).toBeVisible()
          paused = false
        }
        await page.keyboard.press('Escape')
      }

      const settingsTour = async (): Promise<void> => {
        log('settings-tour')
        await page.getByRole('button', { name: '設定' }).first().click()
        await expect(page.getByRole('navigation', { name: '設定の項目' })).toBeVisible()
        for (const section of ['認証情報', 'MCP', '使用量', '監査', '整合性', 'エージェント']) {
          const nav = page.getByRole('button', { name: section, exact: true })
          await nav.click()
          await expect(nav).toHaveAttribute('aria-current', 'true')
        }
        await page.keyboard.press('Escape')
      }

      const profileTabs = async (): Promise<void> => {
        log('profile-tabs')
        for (const tab of ['記憶', 'ツール', '詳細']) {
          const handle = page.getByRole('tab', { name: tab, exact: true })
          await handle.click()
          await expect(handle).toHaveAttribute('aria-selected', 'true')
        }
      }

      const reload = async (): Promise<void> => {
        log('reload')
        await page.reload()
        await waitTranscriptLoaded(page)
        if (paused) {
          await expect(page.getByText('一時停止中のため送信できません')).toBeVisible({
            timeout: 60_000,
          })
        } else {
          await expect
            .poll(async () => namedComposerVisible(page), { timeout: 60_000, intervals: [500] })
            .toBe(true)
        }
      }

      let stoppedEarly = false
      for (let step = 0; step < OPS_PER_SEED; step += 1) {
        const before = violations.length
        const roll = rand()
        try {
          if (step === 0 && !REAL_KEY) await toolSteer()
          else if (roll < 0.4) await send()
          else if (roll < 0.58) {
            log('settle')
            await settle('settle')
          } else if (roll < 0.66) {
            log('stop')
            const stop = page.getByRole('button', { name: '停止' })
            if (await stop.isVisible().catch(() => false)) {
              runningOps.stopWhileRunning += 1
              await markInterrupted()
              await stop.click()
            }
            dropWithdrawn()
            await settle('stop')
          } else if (roll < 0.76) await togglePause()
          else if (roll < 0.86) await reload()
          else if (roll < 0.93) await settingsTour()
          else if (roll < 0.97) await profileTabs()
          else {
            log('viewport')
            await page.setViewportSize({ width: 390, height: 844 })
            // At phone width the workspace opens on the agent list; tap the row to the conversation.
            const row = page.getByRole('button', { name: /Kodama/ }).first()
            if (await row.isVisible().catch(() => false)) await row.click()
            if (paused) {
              await expect(page.getByText('一時停止中のため送信できません')).toBeVisible()
            } else {
              await expect(composer()).toBeVisible()
            }
            await page.setViewportSize({ width: 1280, height: 720 })
            if (paused) {
              await expect(page.getByText('一時停止中のため送信できません')).toBeVisible()
            } else {
              await expect(composer()).toBeVisible()
            }
          }
        } catch (error) {
          fail(
            `step ${step}: ${error instanceof Error ? error.message.slice(0, 200) : String(error)}`,
          )
        }
        await checkInvariants(`step ${step}`)
        if (violations.length > before) {
          stoppedEarly = true
          break
        }
      }

      if (!stoppedEarly) {
        if (paused) await togglePause()
        await settle('final', 120_000)

        for (const entry of sent) {
          const visible = await page
            .getByText(entry.marker)
            .first()
            .isVisible()
            .catch(() => false)
          if (!visible) fail(`sent marker missing at end: ${entry.marker}`)
          const pills = await userPillCount(page, entry.marker)
          if (pills !== 1) fail(`marker in ${pills} user pills (expected 1): ${entry.marker}`)
        }

        if (!REAL_KEY) {
          await refreshAnswered()
          const completed = ((await fakeState().catch(() => null))?.calls ?? []).filter(
            (call) => call.status === 'completed',
          )
          for (const entry of sent) {
            if (!entry.answered && !entry.interrupted) {
              fail(`no completed provider call echoed marker: ${entry.marker}`)
              continue
            }
            if (entry.interrupted || !entry.answered) continue
            // Classify by what the provider actually saw: a steer that joined the current
            // tool turn is first answered by the call right after a tool call; a follow-up
            // starts its own run after a text answer, per docs/agents.md.
            const firstIndex = completed.findIndex((call) =>
              call.userTexts.some((text) => text.includes(entry.marker)),
            )
            if (firstIndex < 0) continue
            const prev = firstIndex > 0 ? completed[firstIndex - 1] : undefined
            if (entry.intent === 'steer' && prev?.kind === 'tool') {
              runningOps.classifiedSteer += 1
            }
            if (entry.intent === 'followUp') {
              if (prev?.kind === 'tool') {
                fail(`follow-up ${entry.marker} joined a tool turn instead of starting its own run`)
              } else {
                runningOps.classifiedFollowUp += 1
              }
            }
          }
        }

        const apiErrors = await page.getByText(/OpenAI API error/).count()
        if (apiErrors > 0) fail(`provider error surfaced in UI ${apiErrors} time(s)`)
        if (pageErrors.length > 0) fail(`page errors: ${pageErrors.join(' | ')}`)
        if (consoleErrors.length > 0) fail(`console errors: ${consoleErrors.join(' | ')}`)
      }

      console.log(
        `[seed ${seed}] steer=${runningOps.steer} followUp=${runningOps.followUp} stopWhileRunning=${runningOps.stopWhileRunning} classifiedSteer=${runningOps.classifiedSteer} classifiedFollowUp=${runningOps.classifiedFollowUp}`,
      )
      expect(violations, `seed=${seed}\n${history.join('\n')}`).toEqual([])
    })
  }

  test('実行中操作がデフォルトシードを通して発生した', async () => {
    test.skip(!!REAL_KEY, 'fake provider only')
    test.skip(
      !IS_DEFAULT_RUN,
      'only enforced for the default seed set (KODAMA_E2E_SEEDS/KODAMA_E2E_OPS unset)',
    )
    console.log(
      `[random] steer=${runningOps.steer} followUp=${runningOps.followUp} stopWhileRunning=${runningOps.stopWhileRunning} classifiedSteer=${runningOps.classifiedSteer} classifiedFollowUp=${runningOps.classifiedFollowUp}`,
    )
    expect(runningOps.classifiedSteer).toBeGreaterThan(0)
    expect(runningOps.classifiedFollowUp).toBeGreaterThan(0)
    expect(runningOps.stopWhileRunning).toBeGreaterThan(0)
  })
})
