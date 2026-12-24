import { uuidv7 } from '../../lib/uuid.ts'
import { env } from 'cloudflare:workers'
import { describe, expect, it, vi } from 'vite-plus/test'
import { listMemoryLedgerByOp } from '../../testing/test-db.repository.ts'
import { jobOutcome } from './job-results.repository.ts'
import { appliedResult } from './statements.repository.ts'
import { applyOperation } from './records.service.ts'
import type { NewRecord } from './records.service.ts'
import { memoryDb, workspaceScope } from './db.ts'
import { extractionCheckpoint, findExtractionCheckpointRow } from './checkpoint.repository.ts'
import type { Scope } from './db.ts'
import {
  findMemoryRecordById,
  listActiveRecordContents,
  pageMemories,
  listScopeMemories,
  memoryRevisions,
  recordScopesByRun,
} from './records.repository.ts'
import type { OperationContext } from './statements.repository.ts'

const db = memoryDb(env.MEMORY_DB)
const NOW = Date.UTC(2026, 9, 1)

function agentScope(): { scope: Scope; agentId: string } {
  const agentId = uuidv7()
  return { scope: `agent:${agentId}`, agentId }
}

function context(opId: string, overrides: Partial<OperationContext> = {}): OperationContext {
  return { opId, jobId: 'job', runId: 'run', actor: 'test', now: NOW, ...overrides }
}

function fact(scope: Scope, agentId: string, content: string, entryTo: number): NewRecord {
  return {
    scope,
    kind: 'fact',
    content,
    origin: 'extraction',
    sourceAgentId: agentId,
    sourceEntries: { from: entryTo, to: entryTo },
    observedAt: NOW,
  }
}

async function activeContents(scope: Scope): Promise<string[]> {
  return listActiveRecordContents(db, scope)
}

async function revision(id: string): Promise<number | undefined> {
  const row = await findMemoryRecordById(db, id)
  return row?.revision
}

async function written(scope: Scope, agentId: string, content: string, entry: number) {
  const result = await applyOperation(db, context(uuidv7()), {
    type: 'write',
    record: fact(scope, agentId, content, entry),
  })
  if (result.status !== 'applied') throw new Error(`write failed: ${result.status}`)
  return result.recordId
}

describe('applying operations', () => {
  it('preserves unknown credential-shaped text in a memory record', async () => {
    const { scope, agentId } = agentScope()
    await written(scope, agentId, 'Key sk-private123456 and xai-private123456', 1)
    expect(await activeContents(scope)).toEqual(['Key sk-private123456 and xai-private123456'])
  })

  it('applies the same supersede once when it is repeated', async () => {
    const { scope, agentId } = agentScope()
    const oldId = await written(scope, agentId, 'uses npm', 100)
    const op = {
      type: 'supersede',
      oldId,
      oldRevision: 1,
      record: fact(scope, agentId, 'uses pnpm', 150),
    } as const

    const first = await applyOperation(db, context('op-supersede'), op)
    const repeat = await applyOperation(db, context('op-supersede'), op)

    expect(first).toMatchObject({ status: 'applied', replayed: false })
    expect(repeat).toEqual({ ...first, replayed: true })
    expect(await activeContents(scope)).toEqual(['uses pnpm'])
  })

  it('reranks an unchanged fact once, preserving provenance and rejecting a competing revision', async () => {
    const { scope, agentId } = agentScope()
    const oldId = await written(scope, agentId, 'uses pnpm', 100)
    const before = await findMemoryRecordById(db, oldId)
    const previous = await memoryRevisions(db, [scope])
    const op = {
      type: 'supersede',
      oldId,
      oldRevision: 1,
      record: {
        scope,
        kind: 'fact',
        content: 'uses pnpm',
        origin: 'consolidation',
        sourceAgentId: agentId,
        importance: 0.9,
        observedAt: NOW + 1,
      },
    } as const
    const winner = context(uuidv7(), { now: NOW + 1 })
    const loser = context(uuidv7(), {
      beforeBatch: vi.fn<() => Promise<void>>().mockImplementationOnce(async () => {
        expect(await applyOperation(db, winner, op)).toEqual({
          status: 'applied',
          recordId: oldId,
          replayed: false,
        })
      }),
    })
    expect(
      await applyOperation(db, loser, {
        ...op,
        record: { ...op.record, importance: 0.1 },
      }),
    ).toEqual({ status: 'conflict', reason: 'changed_during_write', replayed: false })
    const revisions = await memoryRevisions(db, [scope])
    expect(revisions).not.toEqual(previous)
    expect(await applyOperation(db, winner, op)).toEqual({
      status: 'applied',
      recordId: oldId,
      replayed: true,
    })
    expect(await applyOperation(db, context(uuidv7()), op)).toMatchObject({
      status: 'conflict',
      reason: 'target_changed',
    })
    expect(await findMemoryRecordById(db, oldId)).toEqual({
      ...before,
      importance: 0.9,
      revision: 2,
      updatedAt: NOW + 1,
    })
    expect(await memoryRevisions(db, [scope])).toEqual(revisions)
    expect(await listMemoryLedgerByOp(db, { opId: winner.opId })).toMatchObject([
      { action: 'adjust_importance', targetId: oldId, detailJson: '{"from":0.5,"to":0.9}' },
    ])
    expect(await appliedResult(db, loser.opId)).toBeUndefined()
    expect(await listMemoryLedgerByOp(db, { opId: loser.opId })).toMatchObject([
      { action: 'conflict', targetId: oldId },
    ])
  })

  it('returns conflict and changes nothing when the target revision is outdated', async () => {
    const { scope, agentId } = agentScope()
    const oldId = await written(scope, agentId, 'uses npm', 100)
    await applyOperation(db, context(uuidv7()), {
      type: 'supersede',
      oldId,
      oldRevision: 1,
      record: fact(scope, agentId, 'uses pnpm', 150),
    })

    const late = await applyOperation(db, context(uuidv7()), {
      type: 'supersede',
      oldId,
      oldRevision: 1,
      record: fact(scope, agentId, 'uses yarn', 160),
    })

    expect(late).toEqual({ status: 'conflict', reason: 'target_changed', replayed: false })
    expect(await activeContents(scope)).toEqual(['uses pnpm'])
  })

  it('rolls the batch back when the target changes after the precondition read', async () => {
    const { scope, agentId } = agentScope()
    const oldId = await written(scope, agentId, 'uses npm', 100)

    const jobId = uuidv7()
    const opId = uuidv7()
    const result = await applyOperation(
      db,
      context(opId, {
        jobId,
        runId: jobId,
        beforeBatch: vi.fn<() => Promise<void>>().mockImplementationOnce(async () => {
          await applyOperation(db, context(uuidv7()), {
            type: 'supersede',
            oldId,
            oldRevision: 1,
            record: fact(scope, agentId, 'uses yarn', 140),
          })
        }),
      }),
      { type: 'supersede', oldId, oldRevision: 1, record: fact(scope, agentId, 'uses pnpm', 150) },
    )

    expect(result).toEqual({ status: 'conflict', reason: 'changed_during_write', replayed: false })
    expect(await jobOutcome(db, jobId)).toBe('conflict')
    expect(await appliedResult(db, opId)).toBeUndefined()
    expect(await listMemoryLedgerByOp(db, { opId })).toMatchObject([
      { action: 'conflict', targetId: oldId, detailJson: '{"reason":"changed_during_write"}' },
    ])
    expect(await activeContents(scope)).toEqual(['uses yarn'])
    expect(await revision(oldId)).toBe(2)
  })

  it('declines a candidate built on older entries than the record it would replace', async () => {
    const { scope, agentId } = agentScope()
    const correction = await written(scope, agentId, 'uses pnpm', 150)

    const oldExtraction = await applyOperation(db, context(uuidv7()), {
      type: 'supersede',
      oldId: correction,
      oldRevision: 1,
      record: fact(scope, agentId, 'uses npm', 100),
    })

    expect(oldExtraction).toMatchObject({ status: 'stale' })
    expect(await activeContents(scope)).toEqual(['uses pnpm'])
  })

  it('does not let one agent supersede the record of another', async () => {
    const { scope, agentId } = agentScope()
    const oldId = await written(scope, agentId, 'uses npm', 100)

    const result = await applyOperation(db, context(uuidv7()), {
      type: 'supersede',
      oldId,
      oldRevision: 1,
      record: fact(scope, 'other-agent', 'uses pnpm', 150),
    })

    expect(result).toMatchObject({ status: 'conflict', reason: 'other_agent' })
    expect(await activeContents(scope)).toEqual(['uses npm'])
  })

  it('reports a second write of the same content from the same source as a duplicate', async () => {
    const { scope, agentId } = agentScope()
    const id = await written(scope, agentId, 'uses pnpm', 150)
    const jobId = uuidv7()
    const loser = context(uuidv7(), { jobId, runId: jobId })
    const duplicate = () =>
      applyOperation(db, loser, {
        type: 'write',
        record: fact(scope, agentId, 'uses pnpm', 150),
      })

    expect(await duplicate()).toEqual({ status: 'conflict', reason: 'duplicate', replayed: false })
    expect(await jobOutcome(db, jobId)).toBe('conflict')
    expect(await duplicate()).toMatchObject({ status: 'conflict' })
    expect(await appliedResult(db, loser.opId)).toBeUndefined()
    expect(await listMemoryLedgerByOp(db, { opId: loser.opId })).toMatchObject([
      { action: 'conflict', targetId: id, detailJson: '{"reason":"duplicate"}' },
    ])
    expect(await activeContents(scope)).toEqual(['uses pnpm'])
    expect(await revision(id)).toBe(1)
  })

  it('propagates a batch failure that is not a write collision', async () => {
    const { scope, agentId } = agentScope()
    const opId = uuidv7()
    const error = new Error('D1 unavailable during constraint validation')
    const batch = vi.spyOn(db, 'batch').mockRejectedValueOnce(error)
    try {
      await expect(
        applyOperation(db, context(opId), {
          type: 'write',
          record: fact(scope, agentId, 'uses pnpm', 150),
        }),
      ).rejects.toBe(error)
    } finally {
      batch.mockRestore()
    }
    expect(await listMemoryLedgerByOp(db, { opId })).toEqual([])
    expect(await activeContents(scope)).toEqual([])
  })

  it('changes the scope revision for facts but not for events', async () => {
    const { scope, agentId } = agentScope()
    const current = async () => (await memoryRevisions(db, [scope]))[scope]

    await applyOperation(db, context(uuidv7()), {
      type: 'write',
      record: { ...fact(scope, agentId, 'deployed on Friday', 10), kind: 'event' },
    })
    expect(await current()).toBeUndefined()
    await written(scope, agentId, 'uses pnpm', 20)
    const first = await current()
    await written(scope, agentId, 'uses vitest', 30)
    expect(first).toBeDefined()
    expect(await current()).not.toBe(first)
  })
})

describe('checking operations', () => {
  it.each([
    ['empty content', { content: '' }, /1–2000 characters/],
    ['content over 2,000 characters', { content: 'x'.repeat(2_001) }, /1–2000 characters/],
    ['importance above 1', { importance: 1.5 }, /importance/],
    ['an override from a shared record', { scope: 'shared:global', overrides: 'x' }, /overrides/],
    ['a required agent record', { required: true }, /required/],
    [
      'a required shared event',
      { scope: 'shared:global', kind: 'event', required: true },
      /required/,
    ],
  ] as const)('refuses a write with %s', async (_case, change, message) => {
    const { scope, agentId } = agentScope()
    await expect(
      applyOperation(db, context(uuidv7()), {
        type: 'write',
        record: { ...fact(scope, agentId, 'uses pnpm', 1), ...change },
      }),
    ).rejects.toThrow(message)
  })

  it('does not supersede a record of another scope', async () => {
    const { scope, agentId } = agentScope()
    const oldId = await written(scope, agentId, 'uses npm', 100)

    const result = await applyOperation(db, context(uuidv7()), {
      type: 'supersede',
      oldId,
      oldRevision: 1,
      record: fact(agentScope().scope, agentId, 'uses pnpm', 150),
    })

    expect(result).toMatchObject({ status: 'conflict', reason: 'other_scope' })
  })

  it('rejects a page cursor that belongs to another scope', async () => {
    const reader = agentScope()
    const owner = agentScope()
    await written(reader.scope, reader.agentId, 'reader fact', 1)
    const foreign = await written(owner.scope, owner.agentId, 'owner fact', 1)
    await expect(
      listScopeMemories(db, reader.scope, { before: foreign, limit: 10 }),
    ).rejects.toThrow(`Unknown memory cursor: ${foreign}`)
    expect(await activeContents(reader.scope)).toEqual(['reader fact'])
    expect(await activeContents(owner.scope)).toEqual(['owner fact'])
  })

  it('keeps the evidence of the record a consolidation rewrites', async () => {
    const { scope, agentId } = agentScope()
    const oldId = await written(scope, agentId, 'uses npm and pnpm', 120)
    const { sourceEntries: _evidence, ...rewrite } = fact(scope, agentId, 'uses pnpm', 0)

    const result = await applyOperation(db, context(uuidv7()), {
      type: 'supersede',
      oldId,
      oldRevision: 1,
      record: { ...rewrite, origin: 'consolidation' },
    })

    if (result.status !== 'applied') throw new Error(`supersede ${result.status}`)
    const row = await findMemoryRecordById(db, result.recordId)
    expect(row).toMatchObject({ sourceEntryFrom: 120, sourceEntryTo: 120, content: 'uses pnpm' })
  })

  it('does not invalidate a record at a revision that is no longer current', async () => {
    const { scope, agentId } = agentScope()
    const id = await written(scope, agentId, 'uses npm', 100)

    const result = await applyOperation(db, context(uuidv7()), {
      type: 'invalidate',
      id,
      revision: 2,
      reason: 'No longer true',
      evidence: {
        scope,
        sourceAgentId: agentId,
        origin: 'extraction',
        sourceEntries: { from: 200, to: 200 },
      },
    })

    expect(result).toMatchObject({ status: 'conflict', reason: 'target_changed' })
    expect(await revision(id)).toBe(1)
  })
})

it('stores workspace source identity and separate checkpoints', async () => {
  const id = uuidv7()
  const record: NewRecord = {
    scope: `workspace:${id}`,
    kind: 'fact',
    content: 'Exclude enterprise-only products in this comparison.',
    origin: 'extraction',
    sourceKind: 'workspace',
    sourceAgentId: id,
    sourceMeta: JSON.stringify({ actorKind: 'operator', mentions: [] }),
    sourceEntries: { from: 1, to: 1 },
    observedAt: NOW,
  }
  const result = await applyOperation(db, context(uuidv7()), { type: 'write', record })
  if (result.status !== 'applied') throw new Error(`write failed: ${result.status}`)
  expect(await findMemoryRecordById(db, result.recordId)).toMatchObject({
    sourceKind: 'workspace',
    sourceAgentId: id,
    sourceMeta: JSON.stringify({ actorKind: 'operator', mentions: [] }),
  })
  await applyOperation(db, context(uuidv7()), {
    type: 'checkpoint',
    sourceKind: 'workspace',
    agentId: id,
    lastEntryId: 7,
  })
  expect(await extractionCheckpoint(db, id)).toBe(0)
  expect(await findExtractionCheckpointRow(db, id, 'workspace')).toMatchObject({
    sourceKind: 'workspace',
    sourceId: id,
    lastEntryId: 7,
  })
})

it('keeps agent and workspace checkpoint revisions independent for the same id', async () => {
  const id = uuidv7()
  await applyOperation(db, context(uuidv7()), {
    type: 'checkpoint',
    agentId: id,
    lastEntryId: 2,
  })
  await applyOperation(db, context(uuidv7()), {
    type: 'checkpoint',
    sourceKind: 'workspace',
    agentId: id,
    lastEntryId: 5,
  })
  const advanced = await applyOperation(db, context(uuidv7()), {
    type: 'checkpoint',
    agentId: id,
    lastEntryId: 4,
  })
  expect(advanced.status).toBe('applied')
  expect(await extractionCheckpoint(db, id)).toBe(4)
  expect(await findExtractionCheckpointRow(db, id, 'workspace')).toMatchObject({
    lastEntryId: 5,
    revision: 0,
  })
  expect(await findExtractionCheckpointRow(db, id)).toMatchObject({ lastEntryId: 4 })
  expect((await findExtractionCheckpointRow(db, id))?.revision).toBeGreaterThanOrEqual(1)
})

it('filters comparison memories by explicit scopes and source kind', async () => {
  const id = uuidv7()
  const dm = await applyOperation(db, context(uuidv7()), {
    type: 'write',
    record: {
      scope: `agent:${id}`,
      kind: 'fact',
      content: 'DM secret citing entry one',
      origin: 'extraction',
      sourceKind: 'agent',
      sourceAgentId: id,
      sourceEntries: { from: 1, to: 1 },
      observedAt: NOW,
    },
  })
  const room = await applyOperation(db, context(uuidv7()), {
    type: 'write',
    record: {
      scope: `workspace:${id}`,
      kind: 'fact',
      content: 'Room decision citing entry one',
      origin: 'extraction',
      sourceKind: 'workspace',
      sourceAgentId: id,
      sourceEntries: { from: 1, to: 1 },
      observedAt: NOW,
    },
  })
  if (dm.status !== 'applied' || room.status !== 'applied') throw new Error('write failed')
  const roomPage = await pageMemories(
    db,
    [workspaceScope(id)],
    'workspace',
    id,
    [workspaceScope(id)],
    0,
    1,
    10,
  )
  expect(roomPage.map((row) => row.content)).toEqual(['Room decision citing entry one'])
  const dmPage = await pageMemories(db, [`agent:${id}`], 'agent', id, [`agent:${id}`], 0, 1, 10)
  expect(dmPage.map((row) => row.content)).toEqual(['DM secret citing entry one'])
})

it('validates operator receipt hashes before generic operation replay', async () => {
  const id = uuidv7()
  const scope: Scope = `agent:${id}`
  const request = { workspaceId: uuidv7(), requestId: uuidv7(), payloadHash: 'hash-a' }
  const firstContext = {
    ...context('op-operator-receipt'),
    operatorRequest: request,
  }
  const first = await applyOperation(db, firstContext, {
    type: 'write',
    record: {
      scope,
      kind: 'fact',
      content: 'Operator receipt fact',
      origin: 'remember',
      sourceAgentId: id,
      observedAt: NOW,
    },
  })
  expect(first.status).toBe('applied')
  const different = await applyOperation(
    db,
    { ...context('op-operator-receipt'), operatorRequest: { ...request, payloadHash: 'hash-b' } },
    {
      type: 'write',
      record: {
        scope,
        kind: 'fact',
        content: 'Different payload',
        origin: 'remember',
        sourceAgentId: id,
        observedAt: NOW,
      },
    },
  )
  expect(different).toMatchObject({ status: 'conflict', reason: 'request_conflict' })
  const replay = await applyOperation(db, firstContext, {
    type: 'write',
    record: {
      scope,
      kind: 'fact',
      content: 'Operator receipt fact',
      origin: 'remember',
      sourceAgentId: id,
      observedAt: NOW,
    },
  })
  expect(replay).toMatchObject({ status: 'applied', replayed: true })
})

it('preserves source metadata when consolidation inherits evidence', async () => {
  const id = uuidv7()
  const meta = JSON.stringify({ actorKind: 'operator', mentions: [] })
  const written = await applyOperation(db, context(uuidv7()), {
    type: 'write',
    record: {
      scope: `agent:${id}`,
      kind: 'fact',
      content: 'Original fact',
      origin: 'extraction',
      sourceKind: 'agent',
      sourceAgentId: id,
      sourceMeta: meta,
      sourceEntries: { from: 1, to: 1 },
      observedAt: NOW,
    },
  })
  if (written.status !== 'applied') throw new Error('write failed')
  const old = await findMemoryRecordById(db, written.recordId)
  if (old === undefined) throw new Error('Missing record')
  const replaced = await applyOperation(db, context(uuidv7()), {
    type: 'supersede',
    oldId: old.id,
    oldRevision: old.revision,
    record: {
      scope: `agent:${id}`,
      kind: 'fact',
      content: 'Consolidated fact',
      origin: 'consolidation',
      sourceAgentId: id,
      observedAt: NOW,
    },
  })
  if (replaced.status !== 'applied') throw new Error(`supersede failed: ${replaced.status}`)
  expect(await findMemoryRecordById(db, replaced.recordId)).toMatchObject({
    content: 'Consolidated fact',
    sourceMeta: meta,
  })
})

it('reports the changed scope for an invalidation run', async () => {
  const id = uuidv7()
  const scope = workspaceScope(id)
  const written = await applyOperation(
    db,
    { ...context(uuidv7()), runId: 'original-run' },
    {
      type: 'write',
      record: {
        scope,
        kind: 'fact',
        content: 'Room decision to retire',
        origin: 'extraction',
        sourceKind: 'workspace',
        sourceAgentId: id,
        sourceEntries: { from: 1, to: 1 },
        observedAt: NOW,
      },
    },
  )
  if (written.status !== 'applied') throw new Error('write failed')
  const old = await findMemoryRecordById(db, written.recordId)
  if (old === undefined) throw new Error('Missing record')
  const invalidated = await applyOperation(
    db,
    { ...context(uuidv7()), runId: 'invalidate-run' },
    {
      type: 'invalidate',
      id: old.id,
      revision: old.revision,
      reason: 'Replaced by a newer decision',
      evidence: {
        scope,
        origin: 'extraction',
        sourceKind: 'workspace',
        sourceAgentId: id,
        sourceEntries: { from: 2, to: 2 },
      },
    },
  )
  expect(invalidated.status).toBe('applied')
  expect(await recordScopesByRun(db, 'invalidate-run')).toContain(scope)
  const rejected = await applyOperation(
    db,
    { ...context(uuidv7()), runId: 'invalidate-conflict-run' },
    {
      type: 'invalidate',
      id: old.id,
      revision: old.revision + 1,
      reason: 'Stale revision must not notify',
      evidence: {
        scope,
        origin: 'extraction',
        sourceKind: 'workspace',
        sourceAgentId: id,
        sourceEntries: { from: 2, to: 2 },
      },
    },
  )
  expect(rejected.status).toBe('conflict')
  expect(await recordScopesByRun(db, 'invalidate-conflict-run')).not.toContain(scope)
})
