import { env } from 'cloudflare:workers'
import { describe, expect, it } from 'vite-plus/test'
import { uuidv7 } from '../../lib/uuid.ts'
import { context, db, write } from '../../testing/memory.ts'
import {
  listMemoryLedgerByOp,
  listMemoryLedgerOrphanRecords,
} from '../../testing/test-db.repository.ts'
import { agentScope } from './db.ts'
import { listMemoryAgentIds, purgeAgentMemoryBatch } from './purge.repository.ts'
import { insertOp, recordLedger } from './statements.repository.ts'
import { applyOperation } from './records.service.ts'

describe('purgeAgentMemoryBatch', () => {
  it('leaves no ledger row behind a record it deletes in a small batch', async () => {
    const agentId = uuidv7()
    const scope = agentScope(agentId)
    const first = await write({
      scope,
      kind: 'fact',
      content: 'uses npm',
      sourceAgentId: agentId,
      sourceEntries: { from: 1, to: 1 },
    })
    await write({ scope, kind: 'fact', content: 'uses vite', sourceAgentId: agentId })
    const late = await applyOperation(db, context(), {
      type: 'supersede',
      oldId: first,
      oldRevision: 2,
      record: {
        scope,
        kind: 'fact',
        content: 'uses pnpm',
        sourceAgentId: agentId,
        origin: 'remember',
        sourceEntries: { from: 2, to: 2 },
        observedAt: Date.now(),
      },
    })
    expect(late.status).toBe('conflict')
    while ((await purgeAgentMemoryBatch(db, agentId, 1)) > 0)
      expect(await listMemoryLedgerOrphanRecords(db)).toEqual([])
  })
})

it('repairs identifiable legacy skill conflicts so orphan discovery and purge reach only their owner', async () => {
  const agentId = uuidv7()
  const other = uuidv7()
  const key = `${agentId}/deploy`
  const missing = { ...context(), actor: 'memory-agent' }
  const curation = { ...context(), actor: 'consolidation', opId: `curate:${key}@2` }
  const replayed = { ...context(), actor: 'memory-agent' }
  const unrelated = { ...context(), actor: 'memory-agent' }
  const otherMissing = { ...context(), actor: 'memory-agent' }
  await db.batch([
    recordLedger(db, missing, 'conflict', key, { reason: 'no_skill' }),
    recordLedger(db, curation, 'conflict', key, { reason: 'target_changed' }),
    recordLedger(db, replayed, 'conflict', key, { reason: 'target_changed' }),
    insertOp(db, replayed, 'skill_archived', { status: 'applied', recordId: key }),
    recordLedger(db, unrelated, 'conflict', key, { reason: 'target_changed' }),
    recordLedger(db, otherMissing, 'conflict', `${other}/deploy`, { reason: 'no_skill' }),
  ])
  const migration = env.TEST_MIGRATIONS.find(
    (row) => row.name === '0002_skill_conflict_targets.sql',
  )
  if (!migration) throw new Error('Missing skill conflict migration')
  await db.batch(migration.queries.map((query) => db.prepare(query)))
  expect(await listMemoryAgentIds(db, { cursor: '', limit: 100 })).toContain(agentId)
  for (const { opId } of [missing, curation, replayed]) {
    expect(await listMemoryLedgerByOp(db, { opId })).toMatchObject([
      { target: 'skill', targetId: key },
    ])
  }
  expect(await purgeAgentMemoryBatch(db, agentId, 1)).toBe(1)
  expect(await purgeAgentMemoryBatch(db, agentId, 1)).toBe(1)
  expect(await purgeAgentMemoryBatch(db, agentId, 1)).toBe(1)
  expect(await purgeAgentMemoryBatch(db, agentId, 1)).toBe(0)
  for (const { opId } of [missing, curation, replayed])
    expect(await listMemoryLedgerByOp(db, { opId })).toEqual([])
  expect(await listMemoryLedgerByOp(db, { opId: unrelated.opId })).toMatchObject([
    { target: 'record' },
  ])
  expect(await listMemoryLedgerByOp(db, { opId: otherMissing.opId })).toMatchObject([
    { target: 'skill', targetId: `${other}/deploy` },
  ])
})

it('excludes workspace checkpoint claims from memory agent inventory', async () => {
  const agentId = uuidv7()
  const workspaceId = uuidv7()
  await applyOperation(db, context(), {
    type: 'checkpoint',
    agentId,
    lastEntryId: 2,
  })
  await applyOperation(db, context(), {
    type: 'checkpoint',
    sourceKind: 'workspace',
    agentId: workspaceId,
    lastEntryId: 3,
  })
  await applyOperation(db, context(), {
    type: 'checkpoint',
    sourceKind: 'workspace',
    agentId: workspaceId,
    lastEntryId: 4,
  })
  const ids = await listMemoryAgentIds(db, { cursor: '', limit: 100 })
  expect(ids).toContain(agentId)
  expect(ids).not.toContain(workspaceId)
  expect(ids).not.toContain(`workspace:${workspaceId}`)
})
