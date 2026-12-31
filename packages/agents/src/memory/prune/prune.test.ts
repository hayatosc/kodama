import { ROOT_CONVERSATION_ID } from '@earendil-works/pi-durable'
import { evictDurableObject, runDurableObjectAlarm, runInDurableObject } from 'cloudflare:test'
import { env, exports } from 'cloudflare:workers'
import { afterEach, describe, expect, it, vi } from 'vite-plus/test'
import { markContact } from '../../agent/local-db/external-data.repository.ts'
import { pendingChatSteps } from '../../agent/local-db/chat.repository.ts'
import { archiveChatBatch } from '../../agent/runtime/chat-archive.ts'
import { openLocalDb } from '../../agent/local-db/local.ts'
import { createRun, prunedThrough } from '../../agent/local-db/pruning.repository.ts'
import {
  claimOccurrence,
  insertReservation,
  listReservations,
} from '../../agent/local-db/scheduled-tasks.repository.ts'
import { setAlarm } from '../../agent/runtime/alarms.ts'
import { refuseWhenFull, STORAGE_MAINTENANCE_ERROR } from '../../agent/runtime/pruning.ts'
import * as registry from '../../control-plane/registry.service.ts'
import { decodeEvents, waitForAnswer } from '../../testing/rpc.ts'
import { insertConfigVersionStatement } from '../../control-plane/versions.repository.ts'
import { uuidv7 } from '../../lib/uuid.ts'
import {
  BACKGROUND_USAGE,
  COMPACT_AFTER_TURN_7,
  compactedAgent,
  FILLER,
  headOf,
  mockModel,
  say,
  storedEntryIds,
} from '../../testing/conversation.ts'
import type { ToolCall } from '../../testing/model.ts'
import { requestBody, textResponse, toolCallResponse, toolResults } from '../../testing/model.ts'
import {
  listAllMemoryJobs,
  listAllPruneRuns,
  listArchiveSegmentsByAgent,
  updateAgentStatus,
  updateAgentVersions,
  updateScheduledOccurrencesRetryAt,
  updateScheduledOccurrencesState,
} from '../../testing/test-db.repository.ts'
import { searchHistory } from '../archive/history.ts'
import { MEMORY_AGENT_NAME } from '../jobs.ts'
import { extractionCheckpoint } from '../store/checkpoint.repository.ts'
import { memoryDb } from '../store/db.ts'
import { decodeAgentEvent } from '../../events.ts'
import type { HistoryPage } from '../../protocol.ts'
import type { NewRecord } from '../store/records.service.ts'
import { applyOperation } from '../store/records.service.ts'
import { DEFAULT_PRUNE_LIMITS, PRUNE_LIMITS_KEY, pruneLimits } from './runs.ts'
import {
  desiredSettings,
  management,
  newAgentId,
  updateSettings,
} from '../../testing/management.ts'

const db = memoryDb(env.MEMORY_DB)
afterEach(() => vi.restoreAllMocks())

function latestMemorySection(body: string): string {
  const start = body.lastIndexOf('<memory>')
  return start < 0 ? '' : body.slice(start, body.indexOf('</memory>', start))
}

describe('pruning', () => {
  it('pages back through the messages a summary replaced, up to a reset', async () => {
    const agentId = await newAgentId()
    mockModel({ usage: COMPACT_AFTER_TURN_7 })
    await compactedAgent(agentId, 'paged')
    const head = await headOf(agentId)
    if (head === undefined) throw new Error('No summary')
    const stored = (await storedEntryIds(agentId)).filter((id) => id < head)
    const read: number[] = []
    let before: number | undefined = head
    while (before !== undefined) {
      using page: HistoryPage & Disposable = await exports.default.history(agentId, {
        before,
        limit: 3,
      })
      read.unshift(
        ...page.events.flatMap((data) => {
          const event = decodeAgentEvent(data)
          return event?.type === 'entry_appended' ? [event.entry.id] : []
        }),
      )
      before = page.nextBefore
    }
    expect(read).toEqual(stored.toSorted((a, b) => a - b))
    await exports.default.sendMessage(agentId, {
      requestId: 'fresh',
      content: 'Start over.',
      sessionMode: 'new',
    })
    await waitForAnswer(agentId, 'fresh')
    const latest = Math.max(...(await storedEntryIds(agentId)))
    using page = await exports.default.history(agentId, { before: latest + 1 })
    expect(page.events.join()).toContain('Start over.')
    expect(page.events.join()).not.toContain('Turn 8.')
    expect(page.nextBefore).toBeUndefined()
  })

  it('archives the entries before the newest head, deletes them, and the conversation goes on', async () => {
    const agentId = await newAgentId()
    const codename = `zephyrine${agentId.slice(0, 6)}`
    const bodies = mockModel({
      usage: COMPACT_AFTER_TURN_7,
    })
    await compactedAgent(agentId, codename)
    const head = await headOf(agentId)
    expect(head).toBeGreaterThan(1)
    const stub = env.AGENTS.getByName(agentId)
    const sizeAfterExport = () =>
      runInDurableObject(stub, async (_, { storage }) => {
        while (pendingChatSteps(storage)) await archiveChatBatch(storage, env.ARCHIVE, agentId)
        return storage.sql.databaseSize
      })
    const sizeBefore = await sizeAfterExport()

    expect(await stub.prune({ force: true })).toBe('pruned')

    const ids = await storedEntryIds(agentId)
    expect(ids.every((id) => id >= (head ?? 0))).toBe(true)
    const segments = await listArchiveSegmentsByAgent(db, { agentId })
    expect(segments).toHaveLength(1)
    expect(segments[0]?.lastEntry).toBeLessThan(head ?? 0)
    const segment = segments[0]
    if (!segment) throw new Error('Missing archived segment')
    expect(segment.firstEntry).toBeLessThanOrEqual(segment.lastEntry)
    const runs = await runInDurableObject(stub, async (_i, state) => {
      const local = await openLocalDb(state.storage)
      return listAllPruneRuns(local.sql)
    })
    expect(runs).toHaveLength(1)
    expect(runs[0]).toMatchObject({ firstEntry: segment.firstEntry, lastEntry: segment.lastEntry })

    const found = await searchHistory(db, env.ARCHIVE, agentId, codename)
    expect(found.hits.map((hit) => hit.text).join('\n')).toContain(codename)
    const page = await stub.readEntries({ after: 0, limit: 5 })
    expect(page.entries[0]?.text).toContain(codename)
    expect(page.end).toBe(false)
    const throughEntry = page.entries[0]?.id
    if (throughEntry === undefined) throw new Error('Missing archived evidence')
    const correct = async (observedAt: number) => {
      const lesson = await applyOperation(
        db,
        { opId: uuidv7(), jobId: 'job', runId: 'run', actor: 'test', now: 1 },
        {
          type: 'write',
          record: {
            scope: `agent:${agentId}`,
            kind: 'instruction',
            content: `Lesson from a room ${observedAt}`,
            origin: 'extraction',
            sourceKind: 'workspace',
            sourceAgentId: uuidv7(),
            sourceEntries: { from: 1, to: 1 },
            observedAt,
          },
        },
      )
      if (lesson.status !== 'applied') throw new Error('Missing lesson')
      return stub.applyExtractionOperation(
        { opId: uuidv7(), jobId: 'job', runId: 'run', actor: 'test', now: Date.now() },
        {
          type: 'invalidate',
          id: lesson.recordId,
          revision: 1,
          reason: 'Changed',
          evidence: {
            scope: `agent:${agentId}`,
            origin: 'extraction',
            sourceAgentId: agentId,
            sourceEntries: { from: throughEntry, to: throughEntry },
          },
        },
      )
    }
    expect((await correct(Date.now() + 60_000)).status).toBe('stale')
    expect((await correct(1)).status).toBe('applied')
    expect(page.entries.some((entry) => entry.id > throughEntry)).toBe(true)
    const bounded = await stub.readEntries({ after: 0, limit: 5, throughEntry })
    expect(bounded).toEqual({
      entries: page.entries.filter((entry) => entry.id <= throughEntry),
      through: throughEntry,
      end: true,
    })
    expect(await stub.readEntries({ after: throughEntry, limit: 5, throughEntry })).toEqual({
      entries: [],
      through: throughEntry,
      end: true,
    })

    await say(agentId, 'after', 'Still there?')
    expect(bodies.at(-1)).toContain('Summary: the user set a codename')
    expect(bodies.at(-1)).toContain('Still there?')
    const sizeAfter = await sizeAfterExport()
    expect(sizeAfter).toBeLessThanOrEqual(sizeBefore)

    const jobs = await runInDurableObject(
      env.AGENTS.getByName(MEMORY_AGENT_NAME),
      async (_i, state) => {
        const local = await openLocalDb(state.storage)
        return listAllMemoryJobs(local.sql)
      },
    )
    expect(jobs.filter((job) => job.payloadJson.includes(agentId)).map((job) => job.kind)).toEqual([
      'extract',
    ])
    const excluded = await runInDurableObject(stub, async (agent, state) => {
      const reached = Promise.withResolvers<void>()
      const release = Promise.withResolvers<void>()
      const get = env.ARCHIVE.get.bind(env.ARCHIVE)
      const spy = vi.spyOn(env.ARCHIVE, 'get').mockImplementationOnce(async (...args) => {
        const object = await get(...args)
        reached.resolve()
        await release.promise
        return object
      })
      const reading = agent.readEntries({ after: 0, limit: 5 })
      await reached.promise
      markContact(await openLocalDb(state.storage), String(ROOT_CONVERSATION_ID), 'peer', 0)
      release.resolve()
      return reading.finally(() => spy.mockRestore())
    })
    expect(excluded.entries).toEqual(page.entries)
    expect(excluded.through).toBe(page.through)
    expect(excluded.end).toBe(false)
  })

  it('defers harness replacement while an incoming message waits for its credential', async () => {
    const agentId = await newAgentId()
    await updateSettings(agentId, { memoryPolicy: { extract: false, remember: true } })
    mockModel({ usage: COMPACT_AFTER_TURN_7 })
    await compactedAgent(agentId, 'admission-fence')
    const stub = env.AGENTS.getByName(agentId)
    await runInDurableObject(stub, async (agent) => {
      const reached = Promise.withResolvers<void>()
      const release = Promise.withResolvers<void>()
      const lookup = registry.agentRowByObjectName
      vi.spyOn(registry, 'agentRowByObjectName').mockImplementationOnce(async (...args) => {
        reached.resolve()
        await release.promise
        return lookup(...args)
      })
      const sending = agent.sendMessage({ requestId: 'held-admission', content: 'Still there?' })
      try {
        await reached.promise
        expect(await agent.prune({ force: true })).toBe('deferred')
      } finally {
        release.resolve()
        await sending
      }
    })
    await waitForAnswer(agentId, 'held-admission')
    expect(await stub.prune({ force: true })).toBe('pruned')
  })

  it('serves local RPCs during registry catch-up but publishes only the prepared harness', async () => {
    const agentId = await newAgentId()
    await updateSettings(agentId, { memoryPolicy: { extract: false, remember: true } })
    mockModel({ usage: COMPACT_AFTER_TURN_7 })
    await compactedAgent(agentId, 'warm-reopen')
    const settings = { ...(await desiredSettings(agentId)), systemPrompt: 'Missed registry push.' }
    await insertConfigVersionStatement(management, {
      agentId,
      version: 3,
      settingsJson: JSON.stringify(settings),
      schemaVersion: settings.schemaVersion,
      source: 'operator',
      comment: null,
      createdAt: Date.now(),
    }).run()
    await updateAgentVersions(management, { agentId, currentVersion: 3, appliedVersion: 2 })
    const stub = env.AGENTS.getByName(agentId)
    await runInDurableObject(stub, async (agent, state) => {
      let gated = false
      const block = state.blockConcurrencyWhile.bind(state)
      vi.spyOn(state, 'blockConcurrencyWhile').mockImplementation(<T>(run: () => Promise<T>) =>
        block(async () => {
          gated = true
          try {
            return await run()
          } finally {
            gated = false
          }
        }),
      )
      const reached = Promise.withResolvers<boolean>()
      const release = Promise.withResolvers<void>()
      const prepare = env.MANAGEMENT_DB.prepare.bind(env.MANAGEMENT_DB)
      vi.spyOn(env.MANAGEMENT_DB, 'prepare').mockImplementation((sql) => {
        const statement = prepare(sql)
        if (!sql.includes('WHERE object_name =')) return statement
        const bind = statement.bind.bind(statement)
        vi.spyOn(statement, 'bind').mockImplementation((...values) => {
          const bound = bind(...values)
          const all = bound.all.bind(bound)
          vi.spyOn(bound, 'all').mockImplementation(async <T = Record<string, unknown>>() => {
            reached.resolve(gated)
            await release.promise
            return all<T>()
          })
          return bound
        })
        return statement
      })
      const prune = agent.prune({ force: true })
      try {
        expect(await reached.promise).toBe(false)
        const reading = agent.getConfig()
        using local = await env.AGENTS.getByName(agentId).deferredCalls()
        expect(local).toHaveLength(0)
        release.resolve()
        expect((await reading).systemPrompt).toBe(settings.systemPrompt)
      } finally {
        release.resolve()
        expect(await prune).toBe('pruned')
      }
    })
  })

  it('hands pruned entries to extraction only while the memory policy extracts', async () => {
    const jobsOf = (agentId: string) =>
      runInDurableObject(env.AGENTS.getByName(MEMORY_AGENT_NAME), async (_i, state) => {
        const local = await openLocalDb(state.storage)
        return listAllMemoryJobs(local.sql)
          .filter((job) => job.payloadJson.includes(agentId))
          .map((job) => job.kind)
      })
    const [extracting, private_] = [await newAgentId(), await newAgentId()]
    await updateSettings(private_, { memoryPolicy: { extract: false, remember: true } })
    for (const agentId of [extracting, private_]) {
      mockModel({ usage: COMPACT_AFTER_TURN_7 })
      await compactedAgent(agentId, `quokka${agentId.slice(0, 6)}`)
      expect(await env.AGENTS.getByName(agentId).prune({ force: true })).toBe('pruned')
    }

    expect(await jobsOf(extracting)).toContain('extract')
    expect(await jobsOf(private_)).toEqual([])
  })

  it.each(['disabled', 'paused', 'archived'] as const)(
    'does not hand off entries when %s during the checkpoint read',
    async (restriction) => {
      const agentId = await newAgentId()
      const settings = await desiredSettings(agentId)
      mockModel({ usage: COMPACT_AFTER_TURN_7 })
      await compactedAgent(agentId, 'checkpoint-race')
      await runInDurableObject(env.AGENTS.getByName(agentId), async (instance) => {
        let restrictedDuringRead = false
        const prepare = env.MEMORY_DB.prepare.bind(env.MEMORY_DB)
        const spy = vi.spyOn(env.MEMORY_DB, 'prepare').mockImplementation((sql) => {
          const statement = prepare(sql)
          if (!sql.includes('FROM extraction_checkpoints')) return statement
          spy.mockRestore()
          const bind = statement.bind.bind(statement)
          vi.spyOn(statement, 'bind').mockImplementation((...values) => {
            const bound = bind(...values)
            const all = bound.all.bind(bound)
            vi.spyOn(bound, 'all').mockImplementation(async <T = Record<string, unknown>>() => {
              const rows = await all<T>()
              if (restriction === 'disabled') {
                const applied = await instance.applyConfig({
                  agentId,
                  version: 2,
                  settings: {
                    ...settings,
                    memoryPolicy: { ...settings.memoryPolicy, extract: false },
                  },
                })
                restrictedDuringRead = applied.state === 'applied'
              } else {
                await updateAgentStatus(management, { agentId, status: restriction })
                restrictedDuringRead = (await instance.stop()).status === restriction
              }
              return rows
            })
            return bound
          })
          return statement
        })
        expect(await instance.prune({ force: true })).toBe('pruned')
        expect(restrictedDuringRead).toBe(true)
      })
      const jobs = await runInDurableObject(
        env.AGENTS.getByName(MEMORY_AGENT_NAME),
        async (_, state) =>
          listAllMemoryJobs((await openLocalDb(state.storage)).sql).filter((j) =>
            j.payloadJson.includes(agentId),
          ),
      )
      expect(jobs).toEqual([])
      expect(await extractionCheckpoint(db, agentId)).toBe(0)
      expect(await listArchiveSegmentsByAgent(db, { agentId })).toHaveLength(1)
    },
  )

  it('defers the delete while a background compaction runs, then finishes it', async () => {
    const agentId = await newAgentId()
    let release = () => {}
    let gated = false
    let waiting = false
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    mockModel({
      usage: (n) => (n === 10 ? BACKGROUND_USAGE : COMPACT_AFTER_TURN_7(n)),
      gate: () => {
        if (!gated) return undefined
        waiting = true
        return gate
      },
    })
    await compactedAgent(agentId, 'first')
    const firstHead = (await headOf(agentId)) ?? 0
    for (let turn = 9; turn < 11; turn++) await say(agentId, `t${turn}`, `Turn ${turn}.${FILLER}`)
    gated = true
    await say(agentId, 'background', 'Turn 11.')
    await expect.poll(() => waiting).toBe(true)
    const stub = env.AGENTS.getByName(agentId)

    expect(await stub.prune({ force: true })).toBe('deferred')
    const alarm = await runInDurableObject(stub, (_i, state) =>
      state.storage.get('kodama:alarm:prune'),
    )
    expect(alarm).toBeGreaterThan(Date.now())

    release()
    await expect
      .poll(async () => (await headOf(agentId)) ?? 0, { timeout: 10_000 })
      .toBeGreaterThan(firstHead)
    expect(await stub.prune()).toBe('pruned')
    expect((await storedEntryIds(agentId)).every((id) => id >= firstHead)).toBe(true)
    const maintenance = await runInDurableObject(stub, (_i, state) => ({
      recovery: state.storage.kv.get('kodama:alarm:recovery'),
      extract: state.storage.kv.get('kodama:alarm:extract'),
    }))
    expect(maintenance.recovery).toBeUndefined()
    expect(maintenance.extract).toBeGreaterThan(Date.now())
    await say(agentId, 'after-prune', 'Continue after pruning.')
  })

  it('resumes a run that stopped after it was prepared', async () => {
    const agentId = await newAgentId()
    mockModel({ usage: COMPACT_AFTER_TURN_7 })
    await compactedAgent(agentId, 'resumed')
    const head = (await headOf(agentId)) ?? 0
    const stub = env.AGENTS.getByName(agentId)
    await runInDurableObject(stub, async (_i, state) => {
      const local = await openLocalDb(state.storage)
      createRun(local, 1, head - 1, head, Date.now())
    })

    expect(await stub.prune()).toBe('pruned')
    expect(await stub.prune()).toBe('nothing')

    const pruned = await runInDurableObject(stub, async (_i, state) =>
      prunedThrough(await openLocalDb(state.storage)),
    )
    expect(pruned).toBe(head - 1)
    expect((await storedEntryIds(agentId)).every((id) => id >= head)).toBe(true)
  })

  it('schedules pruning when idle above the threshold', async () => {
    const agentId = await newAgentId()
    mockModel({ usage: COMPACT_AFTER_TURN_7 })
    const stub = env.AGENTS.getByName(agentId)
    await runInDurableObject(stub, (_i, state) =>
      state.storage.put(PRUNE_LIMITS_KEY, { thresholdBytes: 0 }),
    )
    await compactedAgent(agentId, 'scheduled')
    const head = (await headOf(agentId)) ?? 0

    const alarm = () =>
      runInDurableObject(stub, (_i, state) => state.storage.get('kodama:alarm:prune'))
    const pruned = async () => (await storedEntryIds(agentId)).every((id) => id >= head)
    await expect.poll(async () => (await alarm()) !== undefined || (await pruned())).toBe(true)
    if ((await alarm()) !== undefined) {
      await runInDurableObject(stub, (_i, state) =>
        state.storage.put('kodama:alarm:prune', Date.now() - 1),
      )
      await runDurableObjectAlarm(stub)
    }

    await expect.poll(pruned).toBe(true)
  })

  it('prunes before admitting a claimed reservation that has never reached Pi', async () => {
    const agentId = await newAgentId()
    await updateSettings(agentId, {
      tools: ['schedule_task'],
      memoryPolicy: { remember: true, extract: false },
    })
    mockModel({ usage: COMPACT_AFTER_TURN_7 })
    await compactedAgent(agentId, 'pending schedule')
    const stub = env.AGENTS.getByName(agentId)
    await runInDurableObject(stub, async (instance, state) => {
      const local = await openLocalDb(state.storage)
      const start = Date.now() - 1000
      const task = insertReservation(
        local,
        {
          sourceTask: 'pending-prune',
          sourceEntry: 1,
          arguments: '{}',
          instruction: 'After maintenance',
          rule: { kind: 'once', start },
          nextDue: start,
        },
        start - 1,
      )
      claimOccurrence(local, task, start, undefined, Date.now() + 3_600_000)
      const hardBytes = state.storage.sql.databaseSize - 1
      await state.storage.put(PRUNE_LIMITS_KEY, { hardBytes })
      await expect(refuseWhenFull(state.storage)).rejects.toThrow(STORAGE_MAINTENANCE_ERROR)
      expect(await instance.prune({ force: true })).toBe('pruned')
      expect(state.storage.sql.databaseSize).toBeLessThanOrEqual(hardBytes)
      updateScheduledOccurrencesRetryAt(local.sql, { retryAt: Date.now() - 1 })
      await setAlarm(state.storage, 'schedule', Date.now() - 1)
      await instance.alarm()
    })
    await expect
      .poll(() =>
        runInDurableObject(
          stub,
          async (_instance, state) =>
            listReservations(await openLocalDb(state.storage)).tasks[0]?.latest?.outcome,
        ),
      )
      .toBe('done')
  })

  it.each(['dispatching', 'submitted'] as const)(
    'still defers pruning for unresolved %s admission evidence',
    async (status) => {
      const agentId = await newAgentId()
      await updateSettings(agentId, { memoryPolicy: { remember: true, extract: false } })
      mockModel({ usage: COMPACT_AFTER_TURN_7 })
      await compactedAgent(agentId, 'protected schedule')
      const stub = env.AGENTS.getByName(agentId)
      await runInDurableObject(stub, async (instance, state) => {
        const local = await openLocalDb(state.storage)
        const start = Date.now() - 1000
        const task = insertReservation(
          local,
          {
            sourceTask: 'protected-prune',
            sourceEntry: 1,
            arguments: '{}',
            instruction: 'Uncertain',
            rule: { kind: 'once', start },
            nextDue: start,
          },
          start - 1,
        )
        claimOccurrence(local, task, start, undefined, Date.now() + 3_600_000)
        updateScheduledOccurrencesState(local.sql, {
          state: status,
          admissionStarted: status === 'dispatching',
        })
        expect(await instance.prune({ force: true })).toBe('deferred')
      })
    },
  )

  it('immediately schedules another bounded slice after successful partial pruning', async () => {
    const agentId = await newAgentId()
    await updateSettings(agentId, { memoryPolicy: { remember: true, extract: false } })
    mockModel({ usage: COMPACT_AFTER_TURN_7 })
    await compactedAgent(agentId, 'small slices')
    await runInDurableObject(env.AGENTS.getByName(agentId), async (instance, state) => {
      await state.storage.put(PRUNE_LIMITS_KEY, { thresholdBytes: 0, runBytes: 1 })
      expect(await instance.prune()).toBe('pruned')
      expect(await state.storage.get('kodama:alarm:prune')).toBeLessThanOrEqual(Date.now())
    })
  })

  it('refuses input above the hard limit with a retryable error', async () => {
    const agentId = await newAgentId()
    const stub = env.AGENTS.getByName(agentId)
    await runInDurableObject(stub, (_i, state) =>
      state.storage.put(PRUNE_LIMITS_KEY, { hardBytes: 0 }),
    )

    const refusal = await runInDurableObject(stub, async (instance, state) => {
      const error = await instance.sendMessage({ requestId: 'refused', content: 'Hello' }).then(
        () => undefined,
        (reason: unknown) => String(reason),
      )
      return { error, scheduled: (await state.storage.get('kodama:alarm:prune')) !== undefined }
    })

    expect(refusal.error).toContain(STORAGE_MAINTENANCE_ERROR)
    expect(refusal.scheduled).toBe(true)
    await runDurableObjectAlarm(stub)
    await expect
      .poll(() => runInDurableObject(stub, (_i, state) => state.storage.get('kodama:alarm:prune')))
      .toBeUndefined()
  })
})

describe('memory agent pruning', () => {
  it('deletes its finished jobs without an archive', async () => {
    mockModel({ usage: () => 5 })
    const stub = env.AGENTS.getByName(MEMORY_AGENT_NAME)
    await runInDurableObject(stub, (_i, state) =>
      state.storage.put(PRUNE_LIMITS_KEY, { thresholdBytes: 0 }),
    )
    try {
      for (const content of ['first candidate', 'second candidate']) {
        const status = await stub.enqueue({
          kind: 'remember',
          sourceAgentId: uuidv7(),
          content,
          sourceEntries: { from: 1, to: 1 },
        })
        await expect
          .poll(async () => (await stub.jobStatus(status.jobId))?.status, { timeout: 10_000 })
          .toBe('settled')
      }
      await expect
        .poll(
          () =>
            runInDurableObject(stub, async (_i, state) =>
              prunedThrough(await openLocalDb(state.storage)),
            ),
          { timeout: 10_000 },
        )
        .toBeGreaterThan(0)
      const segments = await listArchiveSegmentsByAgent(db, { agentId: MEMORY_AGENT_NAME })
      expect(segments).toEqual([])
    } finally {
      await runInDurableObject(stub, (_i, state) => state.storage.delete(PRUNE_LIMITS_KEY))
    }
  })

  it('prunes between jobs while the queue never empties', async () => {
    const stub = () => env.AGENTS.getByName(MEMORY_AGENT_NAME)
    const pruned = () =>
      runInDurableObject(stub(), async (_i, state) =>
        prunedThrough(await openLocalDb(state.storage)),
      )
    const job = (content: string) =>
      stub().enqueue({
        kind: 'remember',
        sourceAgentId: uuidv7(),
        content,
        sourceEntries: { from: 1, to: 1 },
      })
    const status = (jobId: string) => async () => (await stub().jobStatus(jobId))?.status
    const releaseHeld = Promise.withResolvers<void>()
    const nextStarted = Promise.withResolvers<void>()
    const releaseNext = Promise.withResolvers<void>()
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (_input, init) => {
      const body = requestBody(init)
      if (body.includes('held-job') && toolResults(body) === 0) await releaseHeld.promise
      if (body.includes('next-job') && toolResults(body) === 0) {
        nextStarted.resolve()
        await releaseNext.promise
      }
      return textResponse('Done.')
    })
    await runInDurableObject(stub(), (_i, state) =>
      state.storage.put(PRUNE_LIMITS_KEY, { thresholdBytes: 0 }),
    )
    try {
      const warmUp = await job('warm-up-job')
      await expect.poll(status(warmUp.jobId), { timeout: 10_000 }).toBe('settled')
      const before = await pruned()
      const held = await job('held-job')
      const next = await job('next-job')
      releaseHeld.resolve()
      await nextStarted.promise

      expect(await stub().jobStatus(held.jobId)).toMatchObject({ status: 'settled' })
      expect(await pruned()).toBeGreaterThan(before)
      releaseNext.resolve()
      await expect.poll(status(next.jobId), { timeout: 10_000 }).toBe('settled')
    } finally {
      releaseHeld.resolve()
      releaseNext.resolve()
      await runInDurableObject(stub(), (_i, state) => state.storage.delete(PRUNE_LIMITS_KEY))
    }
  })
})

describe('evaluation after pruning', () => {
  it('keeps recall, history, updates, abstention, and request receipts after pruning', async () => {
    const agentId = await newAgentId()
    const codename = `marigold${agentId.slice(0, 6)}`
    let pending: ToolCall | undefined
    const bodies = mockModel({
      usage: COMPACT_AFTER_TURN_7,
      answer: () => {
        const call = pending
        pending = undefined
        return call === undefined ? undefined : toolCallResponse(call)
      },
    })
    await compactedAgent(agentId, codename)
    using first = await exports.default.submission(agentId, 't0')

    const now = Date.now()
    const decision: NewRecord = {
      scope: `agent:${agentId}`,
      kind: 'instruction',
      content: 'Deploy through the staging cluster first',
      origin: 'extraction',
      sourceAgentId: agentId,
      sourceEntries: { from: 1, to: 1 },
      observedAt: now,
    }
    const written = await applyOperation(
      db,
      { opId: uuidv7(), jobId: 'eval', runId: 'eval', actor: 'test', now },
      { type: 'write', record: decision },
    )
    const stub = env.AGENTS.getByName(agentId)
    expect(await stub.prune({ force: true })).toBe('pruned')
    await evictDurableObject(stub)

    await say(agentId, 'recall', 'How do we deploy?')
    expect(bodies.at(-1)).toContain('Deploy through the staging cluster first')
    expect(bodies.at(-1)).toContain('Summary: the user set a codename')

    pending = { name: 'history_search', arguments: { query: codename } }
    await say(agentId, 'history', 'What was the codename?')
    expect(bodies.at(-1)).toContain(`The codename is ${codename}.`)

    if (written.status !== 'applied') throw new Error('The decision was not written')
    const superseded = await applyOperation(
      db,
      { opId: uuidv7(), jobId: 'eval', runId: 'eval', actor: 'test', now: now + 1 },
      {
        type: 'supersede',
        oldId: written.recordId,
        oldRevision: 1,
        record: {
          ...decision,
          content: 'Deploy straight to production',
          sourceEntries: { from: 30, to: 30 },
        },
      },
    )
    expect(superseded.status).toBe('applied')
    await stub.memoryChanged()
    await say(agentId, 'update', 'How do we deploy now?')
    expect(latestMemorySection(bodies.at(-1) ?? '')).toContain('Deploy straight to production')
    expect(latestMemorySection(bodies.at(-1) ?? '')).not.toContain(
      'Deploy through the staging cluster first',
    )

    pending = { name: 'memory_search', arguments: { query: 'quokka sanctuary' } }
    await say(agentId, 'unknown', 'Where is the quokka sanctuary?')
    expect(bodies.at(-1)).toContain('No matching memory.')

    const found = await searchHistory(db, env.ARCHIVE, agentId, codename, {
      before: Date.now() + 1,
    })
    const older = await searchHistory(db, env.ARCHIVE, agentId, codename, { before: 1 })
    expect(found.hits).not.toHaveLength(0)
    expect(older).toMatchObject({ hits: [], complete: true })

    const requests = bodies.length
    const retried = await exports.default.sendMessage(agentId, {
      requestId: 't0',
      content: 'again',
    })
    expect(retried.submissionId).toBe(first?.submission.id)
    if (first?.submission.status !== 'done') throw new Error('Missing initial answer')
    const answer = first.submission.answerEntryId
    expect(await storedEntryIds(agentId)).not.toContain(answer)
    const replay = await exports.default.send(agentId, { requestId: 't0', content: 'again' })
    const events = decodeEvents(await new Response(replay).text())
    expect(events[1]).toMatchObject({
      type: 'snapshot',
      data: { entries: expect.arrayContaining([expect.objectContaining({ id: answer })]) },
    })
    expect(bodies).toHaveLength(requests)
  })
})

it('lets the stored override lower the prune limits but never raise them', async () => {
  await runInDurableObject(env.AGENTS.getByName(uuidv7()), async (_, state) => {
    await state.storage.put(PRUNE_LIMITS_KEY, { thresholdBytes: 10, runBytes: 1e12 })
    expect(await pruneLimits(state.storage)).toEqual({
      ...DEFAULT_PRUNE_LIMITS,
      thresholdBytes: 10,
    })
  })
})
