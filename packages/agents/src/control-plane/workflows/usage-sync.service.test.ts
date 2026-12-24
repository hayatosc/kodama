import { runInDurableObject } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import { expect, it } from 'vite-plus/test'
import { openLocalDb } from '../../agent/local-db/local.ts'
import { usageSince } from '../../agent/local-db/usage.repository.ts'
import { MEMORY_AGENT_NAME } from '../../memory/jobs.ts'
import { credentialCall } from '../../testing/credentials.ts'
import { agentService, newAgentId, seedOnce } from '../../testing/management.ts'
import {
  insertFullUsage,
  listUsageDailyByAgent,
  updateAgentStatus,
} from '../../testing/test-db.repository.ts'
import { usageRecord } from '../../testing/usage.ts'
import { ingestUsage, readUsage, usageCheckpoint } from '../usage.service.ts'
import { PURGE_GRACE_MS } from './lifecycle.service.ts'
import { upsertSetting } from '../settings.repository.ts'
import { purgeAgent } from './purge.service.ts'
import { aggregateUsage, drainUsage } from './usage-sync.service.ts'
import { insertWork } from '../work.repository.ts'
import { workObjectName } from '../../lib/work-object-name.ts'

function toInsertParams(row: ReturnType<typeof usageRecord>) {
  return {
    ...row,
    rateLimited: row.rateLimited ? 1 : 0,
  }
}

it('repairs a committed but unacknowledged page and includes archived and dedicated agents', async () => {
  const call = credentialCall()
  const id = await newAgentId()
  const memoryId = (await seedOnce()).memoryAgentId
  const row = usageRecord({ chargedAgentId: id })
  await runInDurableObject(env.AGENTS.getByName(id), async (_, state) => {
    const local = await openLocalDb(state.storage)
    insertFullUsage(local.sql, toInsertParams(row))
  })
  await runInDurableObject(env.AGENTS.getByName(MEMORY_AGENT_NAME), async (_, state) => {
    const local = await openLocalDb(state.storage)
    insertFullUsage(
      local.sql,
      toInsertParams({ ...row, chargedAgentId: memoryId, actorKind: 'system' }),
    )
  })
  await updateAgentStatus(call.db, { agentId: id, status: 'archived' })
  await ingestUsage(call.db, id, 0, { rows: [row], through: 1, more: false }, call.now)
  await aggregateUsage(call)
  await aggregateUsage(call)
  expect((await usageCheckpoint(call.db, id))?.lastSeq).toBe(1)
  expect((await usageCheckpoint(call.db, memoryId))?.lastSeq).toBe(1)
  expect((await listUsageDailyByAgent(call.db, { chargedAgentId: id }))[0]?.attempts).toBe(1)
  const localRow = await runInDurableObject(env.AGENTS.getByName(id), async (_, state) => {
    const local = await openLocalDb(state.storage)
    return usageSince(local, 0, 1).rows[0]
  })
  expect(localRow?.aggregatedAt).not.toBeNull()
})

it('leaves purged agents out of the freshness of usage', async () => {
  const call = credentialCall()
  const purged = await newAgentId()
  await agentService().deleteAgent(purged)
  const later = Date.now() + PURGE_GRACE_MS + 60_000
  expect((await purgeAgent({ ...call, now: later }, purged)).status).toBe('deleted')

  const freshness = async () =>
    (
      await readUsage(
        call.db,
        { from: '2000-01-01', to: '2100-01-01', groupBy: 'day', limit: 1 },
        Date.now(),
      )
    ).freshness.pendingSources
  for (let run = 0; run < 10 && (await freshness()) > 0; run++)
    await aggregateUsage({ ...call, now: Date.now() })
  expect(await freshness()).toBe(0)
})

it('does not let deleted agents take the slots of live sources in a sweep', async () => {
  const call = credentialCall()
  const deleted: string[] = []
  for (let index = 0; index < 25; index++) {
    const id = await newAgentId()
    await updateAgentStatus(call.db, { agentId: id, status: 'deleted' })
    deleted.push(id)
  }
  const live = await newAgentId()
  const row = usageRecord({ chargedAgentId: live })
  await runInDurableObject(env.AGENTS.getByName(live), async (_, state) => {
    const local = await openLocalDb(state.storage)
    insertFullUsage(local.sql, toInsertParams(row))
  })
  const [first] = deleted
  if (first === undefined) throw new Error('No deleted agent')
  await upsertSetting(call.db, 'usage_sweep_cursor', JSON.stringify(first))

  await aggregateUsage({ ...call, now: Date.now() })
  expect((await usageCheckpoint(call.db, live))?.lastSeq).toBe(1)
})

it.each([
  ['held', 'in_flight', 0],
  ['more', 'succeeded', 20],
] as const)(
  'reports %s when an unfinished head or the page budget stops the drain',
  async (expected, head, ingested) => {
    const call = credentialCall()
    const id = await newAgentId()
    await runInDurableObject(env.AGENTS.getByName(id), async (_, state) => {
      const local = await openLocalDb(state.storage)
      for (let seq = 1; seq <= 21; seq++) {
        const status = seq === 1 ? head : 'succeeded'
        insertFullUsage(
          local.sql,
          toInsertParams(
            usageRecord({
              seq,
              chargedAgentId: id,
              status,
              ...(status === 'in_flight' ? { finishedAt: null, usageState: 'unknown' } : {}),
            }),
          ),
        )
      }
    })
    expect(await drainUsage(call, { agentId: id, objectName: id }, 1)).toBe(expected)
    expect((await usageCheckpoint(call.db, id))?.lastSeq ?? 0).toBe(ingested)
  },
)

it('bounds work usage sweeps and reaches every work across two sweeps while keeping DM usage', async () => {
  const call = credentialCall()
  const research = await newAgentId()
  const workspaceId = crypto.randomUUID()
  const dmRow = usageRecord({ chargedAgentId: research })
  await runInDurableObject(env.AGENTS.getByName(research), async (_, state) => {
    const local = await openLocalDb(state.storage)
    insertFullUsage(local.sql, toInsertParams(dmRow))
  })
  const workIds: string[] = []
  for (let index = 0; index < 21; index++) {
    const workId = crypto.randomUUID()
    workIds.push(workId)
    const now = Date.now() + index
    await insertWork(call.db, {
      workId,
      workspaceId,
      sourceAgentId: research,
      sourceMessageId: `message-${index}`,
      sourceRequestId: `request-${index}`,
      assigneeAgentId: research,
      title: `work-${index}`,
      context: 'usage test',
      sourceContent: 'usage test',
      workspaceRevision: 1,
      memberGeneration: 1,
      inputIds: [],
      status: 'completed',
      revision: 1,
      createdAt: now,
      updatedAt: now,
    })
    await runInDurableObject(
      env.AGENTS.getByName(workObjectName(research, workId)),
      async (_, state) => {
        const local = await openLocalDb(state.storage)
        insertFullUsage(
          local.sql,
          toInsertParams(usageRecord({ chargedAgentId: research, seq: 1 })),
        )
      },
    )
  }
  await aggregateUsage(call)
  const firstCheckpointed = await Promise.all(
    workIds.map(async (workId) => (await usageCheckpoint(call.db, `work:${workId}`))?.lastSeq ?? 0),
  )
  expect(firstCheckpointed.filter((seq) => seq === 1)).toHaveLength(20)
  await aggregateUsage(call)
  const allCheckpointed = await Promise.all(
    workIds.map(async (workId) => (await usageCheckpoint(call.db, `work:${workId}`))?.lastSeq ?? 0),
  )
  expect(allCheckpointed.every((seq) => seq === 1)).toBe(true)
  expect((await usageCheckpoint(call.db, research))?.lastSeq).toBe(1)
})
