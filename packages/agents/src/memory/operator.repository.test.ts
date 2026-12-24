import { env, exports } from 'cloudflare:workers'
import { beforeAll, describe, expect, it } from 'vite-plus/test'
import { uuidv7 } from '../lib/uuid.ts'
import { newAgentId, seedOnce } from '../testing/management.ts'
import { memoryDb, parseScope } from './store/db.ts'
import { applyOperation } from './store/records.service.ts'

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
    expect(
      await exports.default.openWorkspaceMemorySource(roomA.workspaceId, {
        memoryId: valid.recordId ?? '',
      }),
    ).toMatchObject({ available: true, quote: 'Room A decision', seq: 1 })
    expect(
      await exports.default.openWorkspaceMemorySource(roomA.workspaceId, {
        memoryId: mismatched.recordId ?? '',
      }),
    ).toEqual({ available: false })
    expect(
      await exports.default.openWorkspaceMemorySource(roomA.workspaceId, {
        memoryId: missing.recordId ?? '',
      }),
    ).toEqual({ available: false })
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
})
