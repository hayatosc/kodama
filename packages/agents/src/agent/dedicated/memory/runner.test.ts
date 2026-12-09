/**
 * Memory jobs execute serially, only settled extractions without progress can be reopened, failed
 * attempts are retried, and recovery uses Pi's durable submissions rather than duplicating their
 * identity in the queue.
 *
 * @module
 */
import { uuidv7 } from '../../../lib/uuid.ts'
import { evictDurableObject, runDurableObjectAlarm, runInDurableObject } from 'cloudflare:test'
import { env, exports } from 'cloudflare:workers'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vite-plus/test'
import { MEMORY_AGENT_ID } from '../../../memory/jobs.ts'
import type { MemoryJob } from '../../../memory/jobs.ts'
import { JOB_RETRY_DELAYS_MS } from './runner.ts'
import {
  isMemoryAgentRequest,
  requestBody,
  textResponse,
  toolCallResponse,
  toolResults,
} from '../../../testing/model.ts'
import {
  activeContents,
  memoryAgent,
  storedAlwaysLoaded,
  context,
  db,
} from '../../../testing/memory.ts'
import { applyOperation } from '../../../memory/store/records.service.ts'
import { setAlarm } from '../../runtime/alarms.ts'
import { openLocalDb } from '../../local-db/local.ts'
import { jobRow, settleJob } from '../../local-db/memory-jobs.repository.ts'
import {
  listAllUsage,
  listMemoryLedgerByAction,
  updateAgentStatus,
  updateMemoryJobNotBefore,
  updateReopenRunningMemoryJobRaw,
} from '../../../testing/test-db.repository.ts'
import { waitForAnswer } from '../../../testing/rpc.ts'
// Load the provider before RPC calls so Vite's module fetch is outside a short-lived DO request.
import '@earendil-works/pi-ai/api/openai-responses'
import { management, newAgentId, seedOnce } from '../../../testing/management.ts'

// The memory agent needs the seeded installation and its credentials.
beforeAll(seedOnce)

afterEach(() => vi.restoreAllMocks())

describe('usage attribution', () => {
  it('charges queued requester jobs to their source, but consolidation to the system UUID', async () => {
    const sourceAgentId = await newAgentId()
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => textResponse('No changes'))
    const jobs: MemoryJob[] = [
      { kind: 'extract', sourceAgentId, afterEntry: 0 },
      {
        kind: 'remember',
        sourceAgentId,
        content: 'Usage owner',
        sourceEntries: { from: 1, to: 1 },
      },
      { kind: 'consolidate', scope: `agent:${sourceAgentId}`, day: '2026-10-27' },
    ]
    const statuses = await Promise.all(jobs.map((job) => memoryAgent().enqueue(job)))
    for (const status of statuses) {
      await expect
        .poll(async () => (await memoryAgent().jobStatus(status.jobId))?.status, {
          timeout: 10_000,
        })
        .toBe('settled')
    }
    const rows = await runInDurableObject(memoryAgent(), async (_, state) =>
      listAllUsage((await openLocalDb(state.storage)).sql),
    )
    for (const [i, status] of statuses.entries()) {
      const recorded = rows.filter((row) => row.jobId === status.jobId)
      expect(recorded.length).toBeGreaterThan(0)
      expect(
        recorded.every(
          (row) =>
            row.chargedAgentId ===
            (jobs[i]?.kind === 'consolidate' ? MEMORY_AGENT_ID : sourceAgentId),
        ),
      ).toBe(true)
      expect(
        recorded.every((row) => row.actorKind === 'system' && row.usageState === 'reported'),
      ).toBe(true)
    }
    await evictDurableObject(memoryAgent())
    const restored = await runInDurableObject(memoryAgent(), async (_, state) =>
      listAllUsage((await openLocalDb(state.storage)).sql),
    )
    expect(restored).toEqual(rows)
  })
})

describe('extraction redelivery', () => {
  it.each(['declined', 'failed', 'progressed'] as const)(
    'handles a settled %s extraction',
    async (outcome) => {
      let calls = 0
      vi.spyOn(globalThis, 'fetch').mockImplementation(async () => {
        calls += 1
        return textResponse('No checkpoint was written.')
      })
      const job = { kind: 'extract', sourceAgentId: uuidv7(), afterEntry: 0 } as const
      const first = await memoryAgent().enqueue(job)
      await expect
        .poll(async () => (await memoryAgent().jobStatus(first.jobId))?.status, { timeout: 10_000 })
        .toBe('settled')
      if (outcome === 'failed') {
        await runInDurableObject(memoryAgent(), async (_instance, state) => {
          settleJob(await openLocalDb(state.storage), first.jobId, 'failed')
        })
      }
      if (outcome === 'progressed') {
        await applyOperation(db, context(), {
          type: 'checkpoint',
          agentId: job.sourceAgentId,
          lastEntryId: 1,
        })
      }
      const second = await memoryAgent().enqueue(job)
      expect(second.jobId).toBe(first.jobId)
      if (outcome === 'progressed') {
        expect(second.status).toBe('settled')
        expect(calls).toBe(1)
      } else {
        expect(second.status).toBe('queued')
        await expect
          .poll(async () => (await memoryAgent().jobStatus(first.jobId))?.attempts, {
            timeout: 10_000,
          })
          .toBe(2)
        await expect
          .poll(async () => (await memoryAgent().jobStatus(first.jobId))?.status, {
            timeout: 10_000,
          })
          .toBe('settled')
        expect(calls).toBe(2)
      }
    },
  )
})

describe('remember', () => {
  it('saves what the user asks for through the memory agent and loads it on later turns', async () => {
    const agentId = await newAgentId()
    const fact = `The deploy target is region ${agentId.slice(0, 8)}`
    const bodies: string[] = []
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (_input, init) => {
      const body = requestBody(init)
      if (isMemoryAgentRequest(body)) {
        const step = toolResults(body)
        if (step === 0)
          return toolCallResponse({ name: 'memory_search', arguments: { query: fact } })
        if (step === 1) {
          return toolCallResponse({
            name: 'memory_write',
            arguments: { kind: 'fact', content: fact },
          })
        }
        return textResponse('Saved the fact.')
      }
      bodies.push(body)
      if (body.includes('Remember the deploy target') && toolResults(body) === 0) {
        return toolCallResponse({
          name: 'remember',
          arguments: { content: fact },
        })
      }
      return textResponse('OK')
    })

    await exports.default.sendMessage(agentId, {
      requestId: 'remember',
      content: `Remember the deploy target: ${fact}`,
    })
    await waitForAnswer(agentId, 'remember')

    await expect.poll(() => activeContents(agentId), { timeout: 10_000 }).toEqual([fact])
    await expect.poll(() => storedAlwaysLoaded(agentId), { timeout: 10_000 }).toContain(fact)
    await exports.default.sendMessage(agentId, {
      requestId: 'later',
      content: 'Where do we deploy?',
    })
    await waitForAnswer(agentId, 'later')
    expect(bodies.at(-1)).toContain(fact)
    expect(bodies.at(-1)).toContain('<memory>')
  })

  it('reports a conflict when the only operation targets a missing revision', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (_input, init) =>
      toolResults(requestBody(init)) === 0
        ? toolCallResponse({
            name: 'memory_supersede',
            arguments: { oldId: 'missing', oldRevision: 1, kind: 'fact', content: 'New fact' },
          })
        : textResponse('Target changed.'),
    )
    const { jobId } = await memoryAgent().enqueue({
      kind: 'remember',
      sourceAgentId: uuidv7(),
      content: 'New fact',
      sourceEntries: { from: 1, to: 1 },
    })
    await expect
      .poll(() => memoryAgent().jobStatus(jobId), { timeout: 10_000 })
      .toMatchObject({ status: 'settled', outcome: 'conflict', attempts: 1 })
  })

  it('returns the same job when the same remember job is delivered twice', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (_input, init) =>
      toolResults(requestBody(init)) === 0
        ? toolCallResponse({ name: 'memory_decline', arguments: { reason: 'test' } })
        : textResponse('Declined.'),
    )
    const job = {
      kind: 'remember',
      sourceAgentId: uuidv7(),
      content: 'Prefers short answers',
      sourceEntries: { from: 3, to: 3 },
    }

    const first = await memoryAgent().enqueue(job)
    const second = await memoryAgent().enqueue(job)

    expect(second.jobId).toBe(first.jobId)
    await expect
      .poll(async () => (await memoryAgent().jobStatus(first.jobId))?.outcome, { timeout: 10_000 })
      .toBe('declined')
    expect((await memoryAgent().jobStatus(first.jobId))?.attempts).toBe(1)
  })

  it('runs queued jobs one at a time, each without the context of the one before', async () => {
    const candidates = ['first-job-candidate', 'second-job-candidate']
    const mixed: string[] = []
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (_input, init) => {
      const body = requestBody(init)
      if (candidates.every((candidate) => body.includes(candidate))) mixed.push(body)
      return toolResults(body) === 0
        ? toolCallResponse({ name: 'memory_decline', arguments: { reason: 'test' } })
        : textResponse('Declined.')
    })
    const jobs = candidates.map((content) => ({
      kind: 'remember',
      sourceAgentId: uuidv7(),
      content,
      sourceEntries: { from: 1, to: 1 },
    }))

    const statuses = await Promise.all(jobs.map((job) => memoryAgent().enqueue(job)))

    for (const status of statuses) {
      await expect
        .poll(async () => (await memoryAgent().jobStatus(status.jobId))?.outcome, {
          timeout: 10_000,
        })
        .toBe('declined')
    }
    expect(mixed).toEqual([])
  })
})

describe('retries', () => {
  it('queues a failed attempt again, and records a job that fails every attempt', async () => {
    const model = vi.spyOn(globalThis, 'fetch').mockImplementation(
      async () =>
        new Response(JSON.stringify({ error: { message: 'bad', type: 'invalid_request_error' } }), {
          status: 400,
          headers: { 'Content-Type': 'application/json' },
        }),
    )
    const { jobId } = await memoryAgent().enqueue({
      kind: 'remember',
      sourceAgentId: uuidv7(),
      content: 'A job the model never answers',
      sourceEntries: { from: 1, to: 1 },
    })
    // docs/memory.md — Jobs: retried after 1 minute, 10 minutes, and 1 hour.
    expect(JOB_RETRY_DELAYS_MS).toEqual([60_000, 10 * 60_000, 60 * 60_000])
    const attempts = JOB_RETRY_DELAYS_MS.length + 1

    const prepare = env.MEMORY_DB.prepare.bind(env.MEMORY_DB)
    let rejectAudit = true
    let rejected = 0
    let lostResponse = false
    const fault = vi.spyOn(env.MEMORY_DB, 'prepare').mockImplementation((sql) => {
      const statement = prepare(sql)
      if (!/INSERT INTO memory_ledger/i.test(sql)) return statement
      if (rejectAudit) {
        rejected++
        throw new Error('failure audit unavailable')
      }
      const bind = statement.bind.bind(statement)
      vi.spyOn(statement, 'bind').mockImplementation((...values) => {
        const bound = bind(...values)
        vi.spyOn(bound, 'all').mockImplementation(async () => {
          await bind(...values).all()
          lostResponse = true
          throw new Error('failure audit response lost')
        })
        return bound
      })
      return statement
    })
    for (let attempt = 1; attempt < attempts; attempt++) {
      await expect
        .poll(() => memoryAgent().jobStatus(jobId), { timeout: 10_000 })
        .toMatchObject({ status: 'queued', attempts: attempt })
      // Make the delayed retry due now rather than waiting for its delay.
      await runInDurableObject(memoryAgent(), async (_instance, state) => {
        const local = await openLocalDb(state.storage)
        const row = jobRow(local, jobId)
        const delay = JOB_RETRY_DELAYS_MS[attempt - 1] ?? 0
        expect(row?.notBefore).toBeGreaterThan(Date.now() + delay - 10_000)
        expect(row?.notBefore).toBeLessThanOrEqual(Date.now() + delay)
        updateMemoryJobNotBefore(local.sql, { jobId, notBefore: 0 })
        await setAlarm(state.storage, 'jobs', Date.now())
      })
      await runDurableObjectAlarm(memoryAgent())
    }

    await expect.poll(() => rejected).toBeGreaterThan(0)
    const calls = model.mock.calls.length
    expect(await memoryAgent().jobStatus(jobId)).toMatchObject({ status: 'running', attempts })
    await evictDurableObject(memoryAgent())
    rejectAudit = false
    await runDurableObjectAlarm(memoryAgent())
    await expect.poll(() => lostResponse).toBe(true)
    await evictDurableObject(memoryAgent())
    fault.mockRestore()
    await runDurableObjectAlarm(memoryAgent())
    await expect
      .poll(() => memoryAgent().jobStatus(jobId), { timeout: 10_000 })
      .toMatchObject({ status: 'settled', outcome: 'failed', attempts })
    const failures = (await listMemoryLedgerByAction(db, { action: 'job_failed' })).filter(
      (row) => row.targetId === jobId,
    )
    expect(failures).toHaveLength(1)
    expect(failures[0]?.detailJson).toBe(JSON.stringify({ kind: 'remember', attempts }))
    expect(model.mock.calls.length).toBe(calls)
  })
})

describe('memory job recovery', () => {
  it('declines a job recovered for a removed agent without resuming its model work', async () => {
    const sourceAgentId = await newAgentId()
    const model = vi
      .spyOn(globalThis, 'fetch')
      .mockImplementation(async (_input, init) =>
        toolResults(requestBody(init)) === 0
          ? toolCallResponse({ name: 'memory_decline', arguments: { reason: 'test' } })
          : textResponse('Declined.'),
      )
    const stub = memoryAgent()
    const { jobId } = await stub.enqueue({
      kind: 'remember',
      sourceAgentId,
      content: 'Recovered after removal',
      sourceEntries: { from: 1, to: 1 },
    })
    await expect
      .poll(async () => stub.jobStatus(jobId), { timeout: 10_000 })
      .toMatchObject({ status: 'settled', attempts: 1 })
    const calls = model.mock.calls.length

    await runInDurableObject(stub, async (_instance, state) => {
      const local = await openLocalDb(state.storage)
      updateReopenRunningMemoryJobRaw(local.sql, { jobId })
      await setAlarm(state.storage, 'jobs', Date.now() + 60_000)
    })
    await updateAgentStatus(management, { agentId: sourceAgentId, status: 'deleting' })
    await evictDurableObject(stub)
    await runDurableObjectAlarm(stub)

    await expect
      .poll(async () => stub.jobStatus(jobId), { timeout: 10_000 })
      .toMatchObject({ status: 'settled', outcome: 'declined', attempts: 1 })
    expect(model.mock.calls.length).toBe(calls)
  })

  it('settles a completed Pi submission after eviction without another model call or write', async () => {
    const sourceAgentId = await newAgentId()
    const content = 'Deploy only after the checks pass.'
    const model = vi
      .spyOn(globalThis, 'fetch')
      .mockImplementation(async (_input, init) =>
        toolResults(requestBody(init)) === 0
          ? toolCallResponse({ name: 'memory_write', arguments: { kind: 'instruction', content } })
          : textResponse('Saved.'),
      )
    const stub = memoryAgent()
    const { jobId } = await stub.enqueue({
      kind: 'remember',
      sourceAgentId,
      content,
      sourceEntries: { from: 1, to: 1 },
    })
    await expect
      .poll(async () => stub.jobStatus(jobId), { timeout: 10_000 })
      .toMatchObject({ status: 'settled', outcome: 'persisted', attempts: 1 })
    using original = await stub.submission(`${jobId}-1`)
    expect(original?.status).toBe('done')
    expect(model).toHaveBeenCalledTimes(2)

    // Recreate a stop after Pi committed its result but before Kodama settled the job.
    await runInDurableObject(stub, async (_instance, state) => {
      const local = await openLocalDb(state.storage)
      updateReopenRunningMemoryJobRaw(local.sql, { jobId })
      await setAlarm(state.storage, 'jobs', Date.now() + 60_000)
    })
    await evictDurableObject(stub)
    await runDurableObjectAlarm(stub)

    await expect
      .poll(async () => stub.jobStatus(jobId), { timeout: 10_000 })
      .toMatchObject({ status: 'settled', outcome: 'persisted', attempts: 1 })
    using resumed = await stub.submission(`${jobId}-1`)
    expect(resumed?.id).toBe(original?.id)
    expect(await activeContents(sourceAgentId)).toEqual([content])
    expect(model).toHaveBeenCalledTimes(2)
  })
})
