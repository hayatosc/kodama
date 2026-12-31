import { runInDurableObject } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import { describe, expect, it } from 'vite-plus/test'
import { uuidv7 } from '../../lib/uuid.ts'
import { jobId, type MemoryJob } from '../../memory/jobs.ts'
import {
  updateMemoryJobCreatedAt,
  updateMemoryJobNotBefore,
  updateMemoryJobSettled,
} from '../../testing/test-db.repository.ts'
import { openLocalDb } from './local.ts'
import {
  declineJobsOf,
  nextJob,
  retryJob,
  STARVATION_LIMIT_MS,
  startJob,
  storeJob,
} from './memory-jobs.repository.ts'

const agentId = uuidv7()
const consolidate: MemoryJob = { kind: 'consolidate', scope: `agent:${agentId}`, day: '2026-01-01' }
const remember: MemoryJob = {
  kind: 'remember',
  sourceAgentId: agentId,
  content: 'Prefer tabs',
  sourceEntries: { from: 1, to: 1 },
}
const jobs: readonly MemoryJob[] = [
  consolidate,
  { kind: 'extract', sourceAgentId: agentId, afterEntry: 1 },
  remember,
]

describe('nextJob', () => {
  it('takes remember, extract, then consolidate, and the oldest within a kind', async () => {
    await runInDurableObject(env.AGENTS.getByName(uuidv7()), async (_instance, state) => {
      const local = await openLocalDb(state.storage)
      for (const job of jobs) await storeJob(local, job, undefined)
      const newer = await storeJob(
        local,
        { kind: 'consolidate', scope: `agent:${agentId}`, day: '2026-01-02' },
        undefined,
      )
      updateMemoryJobCreatedAt(local.sql, { jobId: newer.jobId, createdAt: 0 })

      const order: string[] = []
      for (let next = nextJob(local, Date.now()); next; next = nextJob(local, Date.now())) {
        order.push(next.jobId === newer.jobId ? 'consolidate (oldest)' : next.kind)
        updateMemoryJobSettled(local.sql, { jobId: next.jobId, outcome: 'persisted' })
      }
      expect(order).toEqual(['remember', 'extract', 'consolidate (oldest)', 'consolidate'])
    })
  })

  it('runs a job overdue by more than the starvation limit ahead of higher priorities', async () => {
    await runInDurableObject(env.AGENTS.getByName(uuidv7()), async (_instance, state) => {
      const local = await openLocalDb(state.storage)
      const waiting = await storeJob(local, consolidate, undefined)
      const fresh = await storeJob(local, remember, undefined)
      const now = Date.now()
      const dueAt = (notBefore: number) =>
        updateMemoryJobNotBefore(local.sql, { jobId: waiting.jobId, notBefore })

      dueAt(now - STARVATION_LIMIT_MS + 1)
      expect(nextJob(local, now)?.jobId).toBe(fresh.jobId)
      dueAt(now - STARVATION_LIMIT_MS)
      expect(nextJob(local, now)?.jobId).toBe(waiting.jobId)
    })
  })

  it('skips a retry until it is due, and resumes a running job first', async () => {
    await runInDurableObject(env.AGENTS.getByName(uuidv7()), async (_instance, state) => {
      const local = await openLocalDb(state.storage)
      const urgent = await storeJob(local, remember, undefined)
      const later = await storeJob(local, consolidate, undefined)
      const now = Date.now()
      retryJob(local, urgent.jobId, now + 60_000)

      expect(nextJob(local, now)?.jobId).toBe(later.jobId)
      expect(nextJob(local, now + 60_000)?.jobId).toBe(urgent.jobId)
      const running = nextJob(local, now)
      if (running === undefined) throw new Error('Missing job')
      startJob(local, running)
      expect(nextJob(local, now + 60_000)?.jobId).toBe(later.jobId)
    })
  })
})

it('orders independent extract sources by their oldest queued job, not entry offsets', async () => {
  await runInDurableObject(env.AGENTS.getByName(uuidv7()), async (_instance, state) => {
    const local = await openLocalDb(state.storage)
    const oldRoom = uuidv7()
    const newRoom = uuidv7()
    const thirdRoom = uuidv7()
    const oldHigh = await storeJob(
      local,
      { kind: 'extract', sourceKind: 'workspace', sourceWorkspaceId: oldRoom, afterEntry: 500 },
      undefined,
    )
    const newLow = await storeJob(
      local,
      { kind: 'extract', sourceKind: 'workspace', sourceWorkspaceId: newRoom, afterEntry: 0 },
      undefined,
    )
    const thirdLow = await storeJob(
      local,
      { kind: 'extract', sourceAgentId: thirdRoom, afterEntry: 1 },
      undefined,
    )
    updateMemoryJobCreatedAt(local.sql, { jobId: oldHigh.jobId, createdAt: 1_000 })
    updateMemoryJobCreatedAt(local.sql, { jobId: newLow.jobId, createdAt: 2_000 })
    updateMemoryJobCreatedAt(local.sql, { jobId: thirdLow.jobId, createdAt: 3_000 })
    const now = Date.now()
    const first = nextJob(local, now)
    expect(first?.jobId).toBe(oldHigh.jobId)
    updateMemoryJobSettled(local.sql, { jobId: oldHigh.jobId, outcome: 'persisted' })
    const second = nextJob(local, now)
    expect(second?.jobId).toBe(newLow.jobId)
  })
})

it('keeps entry order within one source even when a later job was created first', async () => {
  await runInDurableObject(env.AGENTS.getByName(uuidv7()), async (_instance, state) => {
    const local = await openLocalDb(state.storage)
    const roomId = uuidv7()
    const laterEntry = await storeJob(
      local,
      { kind: 'extract', sourceKind: 'workspace', sourceWorkspaceId: roomId, afterEntry: 20 },
      undefined,
    )
    const earlierEntry = await storeJob(
      local,
      { kind: 'extract', sourceKind: 'workspace', sourceWorkspaceId: roomId, afterEntry: 10 },
      undefined,
    )
    updateMemoryJobCreatedAt(local.sql, { jobId: laterEntry.jobId, createdAt: 1_000 })
    updateMemoryJobCreatedAt(local.sql, { jobId: earlierEntry.jobId, createdAt: 2_000 })
    expect(nextJob(local, Date.now())?.jobId).toBe(earlierEntry.jobId)
  })
})

it('keeps DM and workspace extraction sources distinct when they share an ID', async () => {
  await runInDurableObject(env.AGENTS.getByName(uuidv7()), async (_instance, state) => {
    const local = await openLocalDb(state.storage)
    const sharedId = uuidv7()
    const room = await storeJob(
      local,
      { kind: 'extract', sourceKind: 'workspace', sourceWorkspaceId: sharedId, afterEntry: 50 },
      undefined,
    )
    const dm = await storeJob(
      local,
      { kind: 'extract', sourceAgentId: sharedId, afterEntry: 0 },
      undefined,
    )
    updateMemoryJobCreatedAt(local.sql, { jobId: room.jobId, createdAt: 1_000 })
    updateMemoryJobCreatedAt(local.sql, { jobId: dm.jobId, createdAt: 2_000 })
    const now = Date.now()
    expect(nextJob(local, now)?.jobId).toBe(room.jobId)
    updateMemoryJobSettled(local.sql, { jobId: room.jobId, outcome: 'persisted' })
    expect(nextJob(local, now)?.jobId).toBe(dm.jobId)
  })
})

it('ignores a future waiting head when ranking a source by its due head', async () => {
  await runInDurableObject(env.AGENTS.getByName(uuidv7()), async (_instance, state) => {
    const local = await openLocalDb(state.storage)
    const waitingSource = uuidv7()
    const dueSource = uuidv7()
    const waiting = await storeJob(
      local,
      {
        kind: 'extract',
        sourceKind: 'workspace',
        sourceWorkspaceId: waitingSource,
        afterEntry: 0,
      },
      undefined,
    )
    const dueFromWaitingSource = await storeJob(
      local,
      {
        kind: 'extract',
        sourceKind: 'workspace',
        sourceWorkspaceId: waitingSource,
        afterEntry: 50,
      },
      undefined,
    )
    const dueOther = await storeJob(
      local,
      { kind: 'extract', sourceKind: 'workspace', sourceWorkspaceId: dueSource, afterEntry: 0 },
      undefined,
    )
    updateMemoryJobCreatedAt(local.sql, { jobId: waiting.jobId, createdAt: 500 })
    updateMemoryJobCreatedAt(local.sql, { jobId: dueFromWaitingSource.jobId, createdAt: 2_000 })
    updateMemoryJobCreatedAt(local.sql, { jobId: dueOther.jobId, createdAt: 1_500 })
    updateMemoryJobNotBefore(local.sql, { jobId: waiting.jobId, notBefore: Date.now() + 60_000 })
    expect(nextJob(local, Date.now())?.jobId).toBe(dueOther.jobId)
  })
})

it('breaks same-timestamp source ties by job id, not by entry offsets', async () => {
  await runInDurableObject(env.AGENTS.getByName(uuidv7()), async (_instance, state) => {
    const local = await openLocalDb(state.storage)
    let highSource = uuidv7()
    let lowSource = uuidv7()
    let highId = await jobId({
      kind: 'extract',
      sourceKind: 'workspace',
      sourceWorkspaceId: highSource,
      afterEntry: 100,
    })
    let lowId = await jobId({
      kind: 'extract',
      sourceKind: 'workspace',
      sourceWorkspaceId: lowSource,
      afterEntry: 0,
    })
    for (let attempt = 0; attempt < 20 && highId > lowId; attempt++) {
      highSource = uuidv7()
      lowSource = uuidv7()
      highId = await jobId({
        kind: 'extract',
        sourceKind: 'workspace',
        sourceWorkspaceId: highSource,
        afterEntry: 100,
      })
      lowId = await jobId({
        kind: 'extract',
        sourceKind: 'workspace',
        sourceWorkspaceId: lowSource,
        afterEntry: 0,
      })
    }
    expect(highId < lowId).toBe(true)
    const high = await storeJob(
      local,
      { kind: 'extract', sourceKind: 'workspace', sourceWorkspaceId: highSource, afterEntry: 100 },
      undefined,
    )
    const low = await storeJob(
      local,
      { kind: 'extract', sourceKind: 'workspace', sourceWorkspaceId: lowSource, afterEntry: 0 },
      undefined,
    )
    updateMemoryJobCreatedAt(local.sql, { jobId: high.jobId, createdAt: 1_000 })
    updateMemoryJobCreatedAt(local.sql, { jobId: low.jobId, createdAt: 1_000 })
    expect(nextJob(local, Date.now())?.jobId).toBe(high.jobId)
  })
})

it('declines agent jobs without deleting workspace jobs that share the same id suffix', async () => {
  await runInDurableObject(env.AGENTS.getByName(uuidv7()), async (_instance, state) => {
    const local = await openLocalDb(state.storage)
    const roomId = uuidv7()
    const agent = await storeJob(
      local,
      { kind: 'extract', sourceAgentId: roomId, afterEntry: 0 },
      undefined,
    )
    const room = await storeJob(
      local,
      { kind: 'extract', sourceKind: 'workspace', sourceWorkspaceId: roomId, afterEntry: 0 },
      undefined,
    )
    expect(declineJobsOf(local, roomId)).toBe(1)
    expect(nextJob(local, Date.now())?.jobId).toBe(room.jobId)
    expect(agent.jobId).not.toBe(room.jobId)
  })
})
