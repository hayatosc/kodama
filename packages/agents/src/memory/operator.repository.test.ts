import { env, exports } from 'cloudflare:workers'
import { runInDurableObject } from 'cloudflare:test'
import { beforeAll, describe, expect, it, vi } from 'vite-plus/test'
import { openLocalDb } from '../agent/local-db/local.ts'
import { storedMemoryCopy } from '../agent/local-db/memory.repository.ts'
import { uuidv7 } from '../lib/uuid.ts'
import { newAgentId, seedOnce, updateSettings } from '../testing/management.ts'
import { memoryDb, parseScope } from './store/db.ts'
import { applyOperation } from './store/records.service.ts'
import * as recordsRepository from './store/records.repository.ts'
import { findMemoryRecordById, listActiveRecordContents } from './store/records.repository.ts'

beforeAll(seedOnce)

describe('workspace operator memories', () => {
  it('lists scoped memories with provenance and applies conflict-checked mutations', async () => {
    const research = await newAgentId()
    const reviewer = await newAgentId()
    const workspace = await exports.default.createWorkspace({
      requestId: 'operator-memory-create',
      name: 'Memory Room',
      memberIds: [research, reviewer],
    })
    const db = memoryDb(env.MEMORY_DB)
    const context = {
      opId: uuidv7(),
      jobId: 'seed',
      runId: 'seed',
      actor: 'test',
      now: Date.now(),
    }
    const write = (
      scope: string,
      sourceKind: 'agent' | 'workspace',
      content: string,
      sourceMeta?: string,
    ) =>
      applyOperation(
        db,
        { ...context, opId: uuidv7() },
        {
          type: 'write',
          record: {
            scope: parseScope(scope),
            kind: 'fact',
            content,
            origin: 'extraction',
            sourceKind,
            sourceAgentId: sourceKind === 'workspace' ? workspace.workspaceId : research,
            ...(sourceMeta === undefined ? {} : { sourceMeta }),
            observedAt: Date.now(),
          },
        },
      )
    const room = await write(
      `workspace:${workspace.workspaceId}`,
      'workspace',
      'Exclude enterprise-only products in this comparison.',
      JSON.stringify({ actorKind: 'operator', mentions: [research] }),
    )
    if (room.status !== 'applied') throw new Error('seed failed')
    const shared = await write('shared:global', 'agent', 'Write reports in Japanese.')
    if (shared.status !== 'applied') throw new Error('seed failed')
    const page = await exports.default.workspaceMemories(workspace.workspaceId)
    expect(page.memories).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          memoryId: room.recordId,
          scopeKind: 'workspace',
          source: expect.objectContaining({
            kind: 'workspace',
            actorKind: 'operator',
            mentions: [research],
            available: true,
          }),
        }),
        expect.objectContaining({ memoryId: shared.recordId, scopeKind: 'shared' }),
      ]),
    )
    const corrected = await exports.default.mutateWorkspaceMemory(workspace.workspaceId, {
      requestId: 'correct-1',
      action: 'correct',
      memoryId: room.recordId,
      revision: 1,
      content: 'Exclude enterprise-only products from the shortlist.',
    })
    expect(corrected.status).toBe('applied')
    const stale = await exports.default.mutateWorkspaceMemory(workspace.workspaceId, {
      requestId: 'correct-2',
      action: 'correct',
      memoryId: room.recordId,
      revision: 1,
      content: 'stale',
    })
    expect(stale.status).toBe('conflict')
    const afterCorrect = await exports.default.workspaceMemories(workspace.workspaceId)
    const updated = afterCorrect.memories.find((item) => item.memoryId === corrected.memoryId)
    if (updated === undefined) throw new Error('Missing corrected memory')
    const moved = await exports.default.mutateWorkspaceMemory(workspace.workspaceId, {
      requestId: 'move-1',
      action: 'move',
      memoryId: updated.memoryId,
      revision: updated.revision,
      scope: `agent:${reviewer}`,
    })
    expect(moved.status).toBe('applied')
    const deleted = await exports.default.mutateWorkspaceMemory(workspace.workspaceId, {
      requestId: 'delete-1',
      action: 'delete',
      memoryId: moved.memoryId ?? '',
      revision: 1,
    })
    expect(deleted.status).toBe('applied')
  })

  it('enforces permissions, idempotency, move conflicts and source room evidence', async () => {
    const research = await newAgentId()
    const reviewer = await newAgentId()
    const outsider = await newAgentId()
    const roomA = await exports.default.createWorkspace({
      requestId: 'operator-rules-a',
      name: 'Room A',
      memberIds: [research, reviewer],
    })
    const roomB = await exports.default.createWorkspace({
      requestId: 'operator-rules-b',
      name: 'Room B',
      memberIds: [research],
    })
    const sentA = await exports.default.sendWorkspaceMessage(roomA.workspaceId, {
      requestId: 'operator-rules-send-a',
      content: 'Room A decision',
      mentions: [research],
    })
    await exports.default.sendWorkspaceMessage(roomB.workspaceId, {
      requestId: 'operator-rules-send-b',
      content: 'Room B decision',
      mentions: [research],
    })
    await exports.default.stopWorkspace(roomA.workspaceId, {})
    await exports.default.stopWorkspace(roomB.workspaceId, {})
    const db = memoryDb(env.MEMORY_DB)
    const write = (sourceMeta: string, content: string, from = 1, to = 1) =>
      applyOperation(
        db,
        { opId: uuidv7(), jobId: 'seed', runId: 'seed', actor: 'test', now: Date.now() },
        {
          type: 'write',
          record: {
            scope: parseScope(`workspace:${roomA.workspaceId}`),
            kind: 'fact',
            content,
            origin: 'extraction',
            sourceKind: 'workspace',
            sourceAgentId: roomA.workspaceId,
            sourceMeta,
            sourceEntries: { from, to },
            observedAt: Date.now(),
          },
        },
      )
    const valid = await write(
      JSON.stringify({
        actorKind: 'operator',
        mentions: [research],
        messageId: sentA.message.messageId,
      }),
      'Room A decision',
    )
    if (valid.status !== 'applied') throw new Error('seed failed')
    const mismatched = await write(
      JSON.stringify({ actorKind: 'operator', messageId: 'other-message' }),
      'Room A mismatched',
    )
    if (mismatched.status !== 'applied') throw new Error('seed failed')
    const missing = await write(JSON.stringify({ actorKind: 'operator' }), 'Room A missing', 99, 99)
    if (missing.status !== 'applied') throw new Error('seed failed')
    const page = await exports.default.workspaceMemories(roomA.workspaceId)
    const byId = new Map(page.memories.map((item) => [item.memoryId, item]))
    expect(byId.get(valid.recordId)?.source.available).toBe(true)
    expect(byId.get(mismatched.recordId)?.source.available).toBe(false)
    expect(byId.get(missing.recordId)?.source.available).toBe(false)
    const replay = await exports.default.mutateWorkspaceMemory(roomA.workspaceId, {
      requestId: 'rules-replay',
      action: 'correct',
      memoryId: valid.recordId,
      revision: 1,
      content: 'Updated room decision',
    })
    expect(replay.status).toBe('applied')
    const same = await exports.default.mutateWorkspaceMemory(roomA.workspaceId, {
      requestId: 'rules-replay',
      action: 'correct',
      memoryId: valid.recordId,
      revision: 1,
      content: 'Updated room decision',
    })
    expect(same).toEqual(replay)
    const changed = await exports.default.mutateWorkspaceMemory(roomA.workspaceId, {
      requestId: 'rules-replay',
      action: 'correct',
      memoryId: valid.recordId,
      revision: 1,
      content: 'Different payload',
    })
    expect(changed).toEqual({ status: 'conflict', reason: 'request_conflict' })
    let denied = false
    try {
      await exports.default.mutateWorkspaceMemory(roomA.workspaceId, {
        requestId: 'rules-denied',
        action: 'move',
        memoryId: replay.memoryId ?? '',
        revision: 1,
        scope: `agent:${outsider}`,
      })
    } catch (error) {
      denied = String(error).includes('workspace_memory_denied')
    }
    expect(denied).toBe(true)
    const moved = await exports.default.mutateWorkspaceMemory(roomA.workspaceId, {
      requestId: 'rules-move',
      action: 'move',
      memoryId: replay.memoryId ?? '',
      revision: 1,
      scope: `agent:${reviewer}`,
    })
    expect(moved.status).toBe('applied')
    const conflictMove = await exports.default.mutateWorkspaceMemory(roomA.workspaceId, {
      requestId: 'rules-move-conflict',
      action: 'move',
      memoryId: replay.memoryId ?? '',
      revision: 2,
      scope: `agent:${research}`,
    })
    expect(conflictMove.status).toBe('conflict')
    const unavailableCorrect = await exports.default.mutateWorkspaceMemory(roomA.workspaceId, {
      requestId: 'rules-unavailable-correct',
      action: 'correct',
      memoryId: missing.recordId,
      revision: 1,
      content: 'Should fail',
    })
    expect(unavailableCorrect).toEqual({ status: 'conflict', reason: 'source_unavailable' })
    const unavailableDelete = await exports.default.mutateWorkspaceMemory(roomA.workspaceId, {
      requestId: 'rules-unavailable-delete',
      action: 'delete',
      memoryId: missing.recordId,
      revision: 1,
    })
    expect(unavailableDelete.status).toBe('applied')
  })

  it('handles importance edits, historical id collisions, preserved fields and request races', async () => {
    const research = await newAgentId()
    const workspace = await exports.default.createWorkspace({
      requestId: 'operator-collision-create',
      name: 'Collision Room',
      memberIds: [research],
    })
    const db = memoryDb(env.MEMORY_DB)
    const seed = async (input: {
      scope: string
      content: string
      required?: boolean
      pinned?: boolean
      overrides?: string
      kind?: 'fact' | 'instruction'
    }) => {
      const result = await applyOperation(
        db,
        { opId: uuidv7(), jobId: 'seed', runId: 'seed', actor: 'test', now: Date.now() },
        {
          type: 'write',
          record: {
            scope: parseScope(input.scope),
            kind: input.kind ?? 'fact',
            content: input.content,
            origin: 'extraction',
            sourceKind: input.scope.startsWith('workspace:') ? 'workspace' : 'agent',
            sourceAgentId: input.scope.startsWith('workspace:') ? workspace.workspaceId : research,
            ...(input.required === undefined ? {} : { required: input.required }),
            ...(input.pinned === undefined ? {} : { pinned: input.pinned }),
            ...(input.overrides === undefined ? {} : { overrides: input.overrides }),
            observedAt: Date.now(),
          },
        },
      )
      if (result.status !== 'applied') throw new Error('seed failed')
      return result.recordId
    }
    const sharedId = await seed({
      scope: 'shared:global',
      content: 'Shared required rule',
      required: true,
      pinned: true,
    })
    const roomId = await seed({
      scope: `workspace:${workspace.workspaceId}`,
      content: 'Room fact',
      pinned: true,
    })
    const importanceOnly = await exports.default.mutateWorkspaceMemory(workspace.workspaceId, {
      requestId: 'collision-importance',
      action: 'correct',
      memoryId: roomId,
      revision: 1,
      importance: 0.9,
    })
    expect(importanceOnly).toMatchObject({ status: 'applied', memoryId: roomId })
    const staleImportance = await exports.default.mutateWorkspaceMemory(workspace.workspaceId, {
      requestId: 'collision-importance-stale',
      action: 'correct',
      memoryId: roomId,
      revision: 1,
      importance: 0.2,
    })
    expect(staleImportance.status).toBe('conflict')
    const afterImportance = await findMemoryRecordById(db, roomId)
    expect(afterImportance).toMatchObject({
      importance: 0.9,
      pinned: true,
      revision: 2,
    })
    const contentChange = await exports.default.mutateWorkspaceMemory(workspace.workspaceId, {
      requestId: 'collision-content',
      action: 'correct',
      memoryId: roomId,
      revision: 2,
      content: 'Room fact updated',
    })
    expect(contentChange.status).toBe('applied')
    const changedId = contentChange.memoryId ?? ''
    expect(changedId).not.toBe(roomId)
    expect(await findMemoryRecordById(db, changedId)).toMatchObject({ pinned: true })
    const movedAway = await exports.default.mutateWorkspaceMemory(workspace.workspaceId, {
      requestId: 'collision-move-away',
      action: 'move',
      memoryId: changedId,
      revision: 1,
      scope: `agent:${research}`,
    })
    expect(movedAway.status).toBe('applied')
    const movedBack = await exports.default.mutateWorkspaceMemory(workspace.workspaceId, {
      requestId: 'collision-move-back',
      action: 'move',
      memoryId: movedAway.memoryId ?? '',
      revision: 1,
      scope: `workspace:${workspace.workspaceId}`,
    })
    expect(movedBack.status).toBe('applied')
    const returnedId = movedBack.memoryId ?? ''
    expect(returnedId).not.toBe(roomId)
    expect(returnedId).not.toBe(changedId)
    expect(await listActiveRecordContents(db, `workspace:${workspace.workspaceId}`)).toEqual([
      'Room fact updated',
    ])
    const returnedImportance = await exports.default.mutateWorkspaceMemory(workspace.workspaceId, {
      requestId: 'collision-returned-importance',
      action: 'correct',
      memoryId: returnedId,
      revision: 1,
      importance: 0.3,
    })
    expect(returnedImportance).toMatchObject({ status: 'applied', memoryId: returnedId })
    const sharedCorrect = await exports.default.mutateWorkspaceMemory(workspace.workspaceId, {
      requestId: 'collision-shared-correct',
      action: 'correct',
      memoryId: sharedId,
      revision: 1,
      content: 'Shared required rule updated',
    })
    expect(sharedCorrect.status).toBe('applied')
    expect(await findMemoryRecordById(db, sharedCorrect.memoryId ?? '')).toMatchObject({
      required: true,
      pinned: true,
    })
    const overrideId = await seed({
      scope: `agent:${research}`,
      content: 'Agent override',
      overrides: sharedId,
    })
    const overrideCorrect = await exports.default.mutateWorkspaceMemory(workspace.workspaceId, {
      requestId: 'collision-override-correct',
      action: 'correct',
      memoryId: overrideId,
      revision: 1,
      content: 'Agent override updated',
    })
    expect(overrideCorrect.status).toBe('applied')
    expect(await findMemoryRecordById(db, overrideCorrect.memoryId ?? '')).toMatchObject({
      overrides: sharedId,
    })
    const overrideMove = await exports.default.mutateWorkspaceMemory(workspace.workspaceId, {
      requestId: 'collision-override-move',
      action: 'move',
      memoryId: overrideCorrect.memoryId ?? '',
      revision: 1,
      scope: 'shared:global',
    })
    expect(overrideMove).toEqual({ status: 'conflict', reason: 'target_changed' })
    const duplicateSeed = await seed({
      scope: `workspace:${workspace.workspaceId}`,
      content: 'Duplicate source fact',
      kind: 'fact',
    })
    const duplicateOther = await applyOperation(
      db,
      { opId: uuidv7(), jobId: 'seed', runId: 'seed', actor: 'test', now: Date.now() },
      {
        type: 'write',
        record: {
          scope: parseScope(`agent:${research}`),
          kind: 'fact',
          content: 'Duplicate source fact',
          origin: 'extraction',
          sourceKind: 'workspace',
          sourceAgentId: workspace.workspaceId,
          observedAt: Date.now(),
        },
      },
    )
    expect(duplicateOther.status).toBe('applied')
    const moveDuplicate = await exports.default.mutateWorkspaceMemory(workspace.workspaceId, {
      requestId: 'collision-duplicate-move',
      action: 'move',
      memoryId: duplicateSeed,
      revision: 1,
      scope: `agent:${research}`,
    })
    expect(moveDuplicate.status).toBe('conflict')
    const raceSeed = await seed({
      scope: `workspace:${workspace.workspaceId}`,
      content: 'Race seed',
    })
    const [first, second] = await Promise.all([
      exports.default.mutateWorkspaceMemory(workspace.workspaceId, {
        requestId: 'collision-race',
        action: 'correct',
        memoryId: raceSeed,
        revision: 1,
        content: 'Race A',
      }),
      exports.default.mutateWorkspaceMemory(workspace.workspaceId, {
        requestId: 'collision-race',
        action: 'correct',
        memoryId: raceSeed,
        revision: 1,
        content: 'Race B',
      }),
    ])
    const applied = [first, second].find((item) => item.status === 'applied')
    const conflict = [first, second].find((item) => item.status === 'conflict')
    expect(applied?.status).toBe('applied')
    expect(conflict).toEqual({ status: 'conflict', reason: 'request_conflict' })
    const winnerContent = first.status === 'applied' ? 'Race A' : 'Race B'
    const loserContent = first.status === 'applied' ? 'Race B' : 'Race A'
    expect(
      await exports.default.mutateWorkspaceMemory(workspace.workspaceId, {
        requestId: 'collision-race',
        action: 'correct',
        memoryId: raceSeed,
        revision: 1,
        content: winnerContent,
      }),
    ).toEqual(applied)
    expect(
      await exports.default.mutateWorkspaceMemory(workspace.workspaceId, {
        requestId: 'collision-race',
        action: 'correct',
        memoryId: raceSeed,
        revision: 1,
        content: loserContent,
      }),
    ).toEqual({ status: 'conflict', reason: 'request_conflict' })
  })
})

it('keeps the editor on consolidated records and shared memories visible without extraction', async () => {
  const member = await newAgentId()
  const paused = await newAgentId()
  await updateSettings(paused, { memoryPolicy: { remember: true, extract: false } })
  const workspace = await exports.default.createWorkspace({
    requestId: 'operator-consolidated-create',
    name: 'Consolidated Room',
    memberIds: [member, paused],
  })
  const db = memoryDb(env.MEMORY_DB)
  const seed = async (scope: string, origin: 'consolidation' | 'shared') => {
    const result = await applyOperation(
      db,
      { opId: uuidv7(), jobId: 'seed', runId: 'seed', actor: 'test', now: Date.now() },
      {
        type: 'write',
        record: {
          scope: parseScope(scope),
          kind: 'fact',
          content: `Original ${uuidv7()}`,
          origin,
          sourceKind: 'memory',
          sourceAgentId: 'memory',
          sourceMeta: JSON.stringify({ actorKind: 'operator' }),
          observedAt: Date.now(),
        },
      },
    )
    if (result.status !== 'applied') throw new Error('seed failed')
    return result.recordId
  }
  const consolidated = await seed(`agent:${member}`, 'consolidation')
  const shared = await seed('shared:global', 'shared')
  const page = await exports.default.workspaceMemories(workspace.workspaceId)
  expect(page.memories.map((memory) => memory.memoryId)).toEqual(
    expect.arrayContaining([consolidated, shared]),
  )
  const corrected = await exports.default.mutateWorkspaceMemory(workspace.workspaceId, {
    requestId: 'operator-consolidated-correct',
    action: 'correct',
    memoryId: consolidated,
    revision: 1,
    content: 'Corrected by the operator',
  })
  expect(corrected.status).toBe('applied')
  const active = await db
    .prepare('SELECT source_meta_json AS meta FROM memory_records WHERE content = ?')
    .bind('Corrected by the operator')
    .first<{ meta: string }>()
  expect(JSON.parse(active?.meta ?? '{}')).toMatchObject({
    actorKind: 'operator',
    editedBy: 'operator',
    previousRecordId: consolidated,
  })
})

it('keeps personal overrides and refreshes subscribers outside the room after a shared correction', async () => {
  const member = await newAgentId()
  const outside = await newAgentId()
  const workspace = await exports.default.createWorkspace({
    requestId: 'operator-shared-correct-create',
    name: 'Shared Correction Room',
    memberIds: [member],
  })
  const db = memoryDb(env.MEMORY_DB)
  const seed = async (scope: string, content: string, overrides?: string) => {
    const result = await applyOperation(
      db,
      { opId: uuidv7(), jobId: 'seed', runId: 'seed', actor: 'test', now: Date.now() },
      {
        type: 'write',
        record: {
          scope: parseScope(scope),
          kind: 'instruction',
          content,
          origin: overrides === undefined ? 'shared' : 'extraction',
          sourceAgentId: member,
          observedAt: Date.now(),
          ...(overrides === undefined ? {} : { overrides }),
        },
      },
    )
    if (result.status !== 'applied') throw new Error('seed failed')
    return result.recordId
  }
  const shared = await seed('shared:global', 'Shared default before the correction.')
  await seed(`agent:${member}`, 'My own rule instead of the shared default.', shared)
  const prompt = (agentId: string) =>
    runInDurableObject(env.AGENTS.getByName(agentId), async (_instance, state) =>
      storedMemoryCopy(await openLocalDb(state.storage)),
    )
  for (const agentId of [member, outside]) await env.AGENTS.getByName(agentId).memoryChanged()
  expect((await prompt(member))?.text).not.toContain('Shared default')
  expect((await prompt(outside))?.text).toContain('Shared default before the correction.')
  const corrected = await exports.default.mutateWorkspaceMemory(workspace.workspaceId, {
    requestId: 'operator-shared-correct',
    action: 'correct',
    memoryId: shared,
    revision: 1,
    content: 'Shared default after the correction.',
  })
  expect(corrected.status).toBe('applied')
  expect((await prompt(member))?.text).toContain('My own rule instead of the shared default.')
  expect((await prompt(member))?.text).not.toContain('Shared default')
  expect((await prompt(outside))?.text).toContain('Shared default after the correction.')
  expect((await prompt(outside))?.text).not.toContain('before the correction')
})

it('replays a concurrent operator receipt race deterministically', async () => {
  const research = await newAgentId()
  const workspace = await exports.default.createWorkspace({
    requestId: 'receipt-race-create',
    name: 'Receipt Race Room',
    memberIds: [research],
  })
  const db = memoryDb(env.MEMORY_DB)
  const now = Date.now()
  const seeded = await applyOperation(
    db,
    { opId: uuidv7(), jobId: 'seed', runId: 'seed', actor: 'test', now },
    {
      type: 'write',
      record: {
        scope: parseScope(`workspace:${workspace.workspaceId}`),
        kind: 'fact',
        content: 'Receipt race seed',
        origin: 'extraction',
        sourceKind: 'workspace',
        sourceAgentId: workspace.workspaceId,
        observedAt: now,
      },
    },
  )
  if (seeded.status !== 'applied') throw new Error('seed failed')
  const old = await findMemoryRecordById(db, seeded.recordId)
  if (old === undefined) throw new Error('Missing seed')
  const bothMissed = Promise.withResolvers<void>()
  const releaseLoser = Promise.withResolvers<void>()
  const original = recordsRepository.findWorkspaceMemoryRequest
  let reads = 0
  vi.spyOn(recordsRepository, 'findWorkspaceMemoryRequest').mockImplementation(async (...args) => {
    const result = await original(...args)
    reads += 1
    if (reads === 2) {
      bothMissed.resolve()
      await releaseLoser.promise
    }
    return result
  })
  const operatorContext = (hash: string) => ({
    opId: `${workspace.workspaceId}:receipt-race`,
    jobId: `operator:${workspace.workspaceId}`,
    runId: 'receipt-race',
    actor: 'operator',
    now,
    operatorRequest: {
      workspaceId: workspace.workspaceId,
      requestId: 'receipt-race',
      payloadHash: hash,
    },
  })
  const operation = (content: string) => ({
    type: 'supersede' as const,
    oldId: old.id,
    oldRevision: old.revision,
    record: {
      scope: old.scope,
      kind: old.kind,
      content,
      origin: old.origin,
      sourceKind: 'workspace' as const,
      sourceAgentId: old.sourceAgentId,
      sourceMeta: old.sourceMeta ?? undefined,
      operatorEdit: true,
      observedAt: now,
    },
  })
  const first = applyOperation(db, operatorContext('hash-a'), operation('Receipt A'))
  const second = applyOperation(db, operatorContext('hash-b'), operation('Receipt B'))
  await bothMissed.promise
  const winner = await Promise.race([first, second])
  expect(winner.status).toBe('applied')
  releaseLoser.resolve()
  const results = await Promise.all([first, second])
  const loser = results.find((result) => result !== winner)
  expect(loser).toMatchObject({ status: 'conflict', reason: 'request_conflict' })
})
