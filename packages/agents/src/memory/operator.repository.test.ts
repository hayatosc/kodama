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
})
