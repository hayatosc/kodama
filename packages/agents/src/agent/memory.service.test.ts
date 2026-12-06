import { uuidv7 } from '../lib/uuid.ts'
import { evictDurableObject, runDurableObjectAlarm, runInDurableObject } from 'cloudflare:test'
import { env, exports } from 'cloudflare:workers'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vite-plus/test'
import { applyOperation } from '../memory/store/records.service.ts'
import { extractionCheckpoint } from '../memory/store/checkpoint.repository.ts'
import {
  refreshAlwaysLoaded,
  refreshAlwaysLoadedIfChanged,
  storedMemoryText,
} from '../memory/working/always-loaded.service.ts'
import { openLocalDb } from './local-db/local.ts'
import {
  isMemoryAgentRequest,
  requestBody,
  textResponse,
  toolCallResponse,
  toolResults,
} from '../testing/model.ts'
import { activeContents, db } from '../testing/memory.ts'
import { waitForAnswer } from '../testing/rpc.ts'
import { alarmAt, setAlarm } from './runtime/alarms.ts'
import { EXTRACT_IDLE_DELAY_MS, runExtraction } from './memory.service.ts'
import { withHarness } from '../testing/harness.ts'
import type { WorkingMemoryDeps } from '../memory/working/deps.ts'
import { BACKGROUND_CONTEXT } from '@earendil-works/chord/context'
// Load the provider before RPC calls so Vite's module fetch is outside a short-lived DO request.
import '@earendil-works/pi-ai/api/openai-responses'
import { newAgentId, updateSettings, seedOnce } from '../testing/management.ts'
import { MEMORY_AGENT_NAME } from '../memory/jobs.ts'
import { listAllMemoryJobs } from '../testing/test-db.repository.ts'

// The memory agent needs the seeded installation and its credentials.
beforeAll(seedOnce)

afterEach(() => vi.restoreAllMocks())

describe('extraction', () => {
  it.each([false, true])(
    'extracts idle entries after eviction=%s and advances its checkpoint',
    async (evict) => {
      const agentId = await newAgentId()
      const decision = `We decided to deploy with wrangler ${agentId.slice(0, 8)}`
      vi.spyOn(globalThis, 'fetch').mockImplementation(async (_input, init) => {
        const body = requestBody(init)
        if (!isMemoryAgentRequest(body)) return textResponse('Noted.')
        const step = toolResults(body)
        if (step === 0) return toolCallResponse({ name: 'read_entries', arguments: {} })
        if (step === 1) {
          const entry = /#(\d+) user: We decided/.exec(body)?.[1]
          return toolCallResponse({
            name: 'memory_write',
            arguments: { kind: 'fact', content: decision, sourceEntryFrom: Number(entry) },
          })
        }
        if (step === 2) {
          const through = /through #(\d+)/.exec(body)?.[1]
          return toolCallResponse({
            name: 'finish_extraction',
            arguments: { lastEntryId: Number(through) },
          })
        }
        return textResponse('Extracted.')
      })
      await exports.default.sendMessage(agentId, { requestId: 'decide', content: decision })
      await waitForAnswer(agentId, 'decide')

      const stub = env.AGENTS.getByName(agentId)
      // The extraction alarm is due ten minutes after the agent goes idle; make it due now.
      await runInDurableObject(stub, (_instance, state) =>
        state.storage.put('kodama:alarm:extract', Date.now() - 1),
      )
      if (evict) await evictDurableObject(stub)
      await runDurableObjectAlarm(stub)

      await expect.poll(() => activeContents(agentId), { timeout: 10_000 }).toEqual([decision])
      await expect
        .poll(() => extractionCheckpoint(db, agentId), { timeout: 10_000 })
        .toBeGreaterThan(0)
      expect(
        await runInDurableObject(stub, (_instance, state) => alarmAt(state.storage, 'extract')),
      ).toBeUndefined()
      await evictDurableObject(stub)
      expect(
        await runInDurableObject(stub, (_instance, state) => alarmAt(state.storage, 'extract')),
      ).toBeUndefined()
    },
  )

  it('does not hand entries over when a version disabling extraction applies after the alarm is set', async () => {
    const agentId = await newAgentId()
    const memoryRequests: string[] = []
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (_input, init) => {
      const body = requestBody(init)
      if (isMemoryAgentRequest(body)) memoryRequests.push(body)
      return textResponse('Noted.')
    })
    await exports.default.sendMessage(agentId, { requestId: 'private', content: 'Keep this out' })
    await waitForAnswer(agentId, 'private')
    const stub = env.AGENTS.getByName(agentId)
    // The idle agent has its extraction alarm set.
    await expect
      .poll(() => runInDurableObject(stub, (_instance, state) => alarmAt(state.storage, 'extract')))
      .toBeDefined()

    const written = await updateSettings(agentId, {
      memoryPolicy: { extract: false, remember: true },
    })
    expect(written.apply.appliedVersion).toBe(2)
    await runInDurableObject(stub, (_instance, state) =>
      state.storage.put('kodama:alarm:extract', Date.now() - 1),
    )
    await runDurableObjectAlarm(stub)

    const jobs = await runInDurableObject(
      env.AGENTS.getByName(MEMORY_AGENT_NAME),
      async (_i, state) => listAllMemoryJobs((await openLocalDb(state.storage)).sql),
    )
    expect(jobs.filter((job) => job.payloadJson.includes(agentId))).toEqual([])
    expect(memoryRequests).toEqual([])
    expect(await extractionCheckpoint(db, agentId)).toBe(0)
    expect(
      await runInDurableObject(stub, (_instance, state) => alarmAt(state.storage, 'extract')),
    ).toBeUndefined()
  })

  it('queues no entries of an agent paused while their range was read', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => textResponse('Noted.'))
    const agentId = await withHarness({}, async (harness, state) => {
      const root = await harness.root(BACKGROUND_CONTEXT)
      const submission = await root.submit({ type: 'input', content: 'Hello' }, BACKGROUND_CONTEXT)
      await submission.wait(BACKGROUND_CONTEXT)
      const id = state.id.name
      if (id === undefined) throw new Error('Missing agent name')
      await state.storage.put('kodama:extract-pending', true)
      let paused = false
      // The pause lands after the alarm checked the agent, while it reads the checkpoint.
      const pausing = new Proxy(env.MEMORY_DB, {
        get(target, key) {
          if (key === 'prepare')
            return (sql: string) => {
              paused = true
              return target.prepare(sql)
            }
          const value: unknown = Reflect.get(target, key)
          return typeof value === 'function' ? value.bind(target) : value
        },
      })
      const memory: WorkingMemoryDeps = {
        env: { ...env, MEMORY_DB: pausing },
        serialize: (operation) => operation(),
        agentId: () => id,
        local: () => openLocalDb(state.storage),
        sharedSpaces: async () => [],
      }
      await runExtraction(memory, harness, state.storage, () => paused)
      expect(paused).toBe(true)
      expect(await state.storage.get('kodama:extract-pending')).toBe(true)
      return id
    })
    const jobs = await runInDurableObject(
      env.AGENTS.getByName(MEMORY_AGENT_NAME),
      async (_i, state) => listAllMemoryJobs((await openLocalDb(state.storage)).sql),
    )
    expect(jobs.filter((job) => job.payloadJson.includes(agentId))).toEqual([])
  })

  it('does not schedule extraction for an agent with no activity', async () => {
    const stub = env.AGENTS.getByName(uuidv7())
    expect(
      await runInDurableObject(stub, (_instance, state) => alarmAt(state.storage, 'extract')),
    ).toBeUndefined()
  })

  it('preserves the pending idle deadline when an idle object reopens', async () => {
    const stub = env.AGENTS.getByName(uuidv7())
    const due = Date.now() + 60_000
    await runInDurableObject(stub, async (_instance, state) => {
      await setAlarm(state.storage, 'extract', due)
    })
    await evictDurableObject(stub)
    const reopened = await runInDurableObject(stub, (_instance, state) =>
      alarmAt(state.storage, 'extract'),
    )
    expect(reopened).toBe(due)
  })

  it('starts a new ten-minute idle delay after new activity finishes', async () => {
    const agentId = await newAgentId()
    const stub = env.AGENTS.getByName(agentId)
    const response = Promise.withResolvers<void>()
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => {
      await response.promise
      return textResponse('Done.')
    })
    const previousDue = Date.now() + 60_000
    await runInDurableObject(stub, (_instance, state) =>
      setAlarm(state.storage, 'extract', previousDue),
    )
    await exports.default.sendMessage(agentId, { requestId: 'again', content: 'New activity' })
    const finishedAt = Date.now()
    try {
      const whileBusy = await runInDurableObject(stub, (_instance, state) =>
        alarmAt(state.storage, 'extract'),
      )
      expect(whileBusy).toBeUndefined()
    } finally {
      response.resolve()
    }
    await waitForAnswer(agentId, 'again')
    await expect
      .poll(() => runInDurableObject(stub, (_instance, state) => alarmAt(state.storage, 'extract')))
      .toBeGreaterThanOrEqual(finishedAt + EXTRACT_IDLE_DELAY_MS)
  })
})

describe('always-loaded memory', () => {
  it('picks up a change whose notice was lost once the revision check interval has passed', async () => {
    const agentId = await newAgentId()
    const stub = env.AGENTS.getByName(agentId)
    let clock = Date.UTC(2026, 9, 1)

    const texts = await runInDurableObject(stub, async (_instance, state) => {
      const local = await openLocalDb(state.storage)
      const memory = {
        env,
        agentId: () => agentId,
        local: () => Promise.resolve(local),
        sharedSpaces: () => Promise.resolve(['global']),
        now: () => clock,
      }
      await refreshAlwaysLoaded(memory)
      await applyOperation(
        db,
        { opId: uuidv7(), jobId: 'job', runId: 'run', actor: 'test', now: clock },
        {
          type: 'write',
          record: {
            scope: `agent:${agentId}`,
            kind: 'instruction',
            content: 'Answer in Japanese',
            origin: 'remember',
            sourceAgentId: agentId,
            sourceEntries: { from: 1, to: 1 },
            observedAt: clock,
          },
        },
      )
      clock += 1_000
      await refreshAlwaysLoadedIfChanged(memory)
      const early = await storedMemoryText(memory)
      clock += 60_000
      await refreshAlwaysLoadedIfChanged(memory)
      return { early, late: await storedMemoryText(memory) }
    })

    expect(texts.early).not.toContain('Answer in Japanese')
    expect(texts.late).toContain('Answer in Japanese')
  })
})
