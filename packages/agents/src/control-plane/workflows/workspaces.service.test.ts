import { evictDurableObject, listDurableObjectIds, runInDurableObject } from 'cloudflare:test'
import { env, exports } from 'cloudflare:workers'
import { beforeEach, describe, expect, it } from 'vite-plus/test'
import { stableArgsJson } from '../../lib/stable-args-json.ts'
import { uuidv7 } from '../../lib/uuid.ts'
import { workspaceObjectName } from '../../lib/workspace-object-name.ts'
import { management, newAgentId, seedOnce } from '../../testing/management.ts'
import { updateAgentStatus } from '../../testing/test-db.repository.ts'
import {
  projectWorkspaceDirectory,
  findWorkspaceById,
  insertWorkspaceDirectory,
} from '../workspace.repository.ts'
import type { CreateWorkspaceRequest } from '../../protocol.ts'

async function hasStorage(name: string): Promise<boolean> {
  const id = env.AGENTS.idFromName(name)
  return (await listDurableObjectIds(env.AGENTS)).some((listed) => listed.equals(id))
}

function rejection(promise: Promise<unknown>): Promise<string> {
  return Promise.resolve(promise).then(
    () => 'accepted',
    (error: unknown) => String(error),
  )
}

describe('workspace lifecycle RPC', () => {
  beforeEach(async () => {
    await management.prepare('DELETE FROM workspaces').run()
  })

  it('creates, updates, changes members, archives and restores with stable IDs', async () => {
    await seedOnce()
    const first = await newAgentId()
    const second = await newAgentId()
    const created = await exports.default.createWorkspace({
      requestId: 'create-1',
      name: 'Research',
      instructions: 'Plan the study',
      memberIds: [first, second],
    })
    expect(created.workspaceId).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-7/)
    expect(created.status).toBe('active')
    expect(created.name).toBe('Research')
    expect(created.instructions).toBe('Plan the study')
    expect(created.members.map((member) => member.agentId)).toEqual([first, second])
    expect(created.members.map((member) => member.displayName)).toEqual([
      `test ${first.slice(0, 8)}`,
      `test ${second.slice(0, 8)}`,
    ])
    const objectName = workspaceObjectName(created.workspaceId)
    expect(await hasStorage(objectName)).toBe(true)

    const listed = await exports.default.listWorkspaces()
    expect(listed).toEqual([
      {
        workspaceId: created.workspaceId,
        name: 'Research',
        status: 'active',
        members: created.members,
        createdAt: created.createdAt,
        updatedAt: created.updatedAt,
      },
    ])
    expect(await exports.default.listWorkspaces({ query: 'search' })).toHaveLength(1)
    expect(await exports.default.listWorkspaces({ query: 'zebra' })).toHaveLength(0)
    expect(await exports.default.listWorkspaces({ memberAgentId: second })).toHaveLength(1)

    const updated = await exports.default.updateWorkspace(created.workspaceId, {
      requestId: 'update-1',
      name: 'Research Lab',
      instructions: 'Plan and review',
    })
    expect(updated.name).toBe('Research Lab')
    expect(updated.instructions).toBe('Plan and review')
    expect(updated.updatedAt).toBeGreaterThan(created.updatedAt)

    const members = await exports.default.changeWorkspaceMembers(created.workspaceId, {
      requestId: 'members-1',
      memberIds: [second],
    })
    expect(members.members.map((member) => member.agentId)).toEqual([second])
    const directory = await findWorkspaceById(management, created.workspaceId)
    expect(directory?.memberIds).toEqual([second])
    expect(directory?.name).toBe('Research Lab')

    const archived = await exports.default.archiveWorkspace(created.workspaceId, {
      requestId: 'archive-1',
    })
    expect(archived.status).toBe('archived')
    expect((await findWorkspaceById(management, created.workspaceId))?.status).toBe('archived')
    expect(
      (await exports.default.listWorkspaces({ status: 'archived' })).map((w) => w.workspaceId),
    ).toEqual([created.workspaceId])
    expect(await exports.default.listWorkspaces({ status: 'active' })).toEqual([])
    expect((await exports.default.getWorkspace(created.workspaceId)).status).toBe('archived')
    expect(
      await rejection(
        exports.default.updateWorkspace(created.workspaceId, { requestId: 'update-2', name: 'No' }),
      ),
    ).toMatch(/workspace_unavailable/)
    expect(
      await rejection(
        exports.default.changeWorkspaceMembers(created.workspaceId, {
          requestId: 'members-2',
          memberIds: [first],
        }),
      ),
    ).toMatch(/workspace_unavailable/)

    const restored = await exports.default.restoreWorkspace(created.workspaceId, {
      requestId: 'restore-1',
    })
    expect(restored.status).toBe('active')
    expect((await findWorkspaceById(management, created.workspaceId))?.status).toBe('active')
  })

  it('replays create, edit and lifecycle requests without duplicating or reverting state', async () => {
    await seedOnce()
    const first = await newAgentId()
    const second = await newAgentId()
    const request: CreateWorkspaceRequest = {
      requestId: 'same-create',
      name: 'Research',
      memberIds: [first, second],
    }
    const created = await exports.default.createWorkspace(request)
    const replayed = await exports.default.createWorkspace(request)
    expect(replayed.workspaceId).toBe(created.workspaceId)
    expect(await exports.default.listWorkspaces()).toHaveLength(1)
    expect(
      await rejection(exports.default.createWorkspace({ ...request, name: 'Different' })),
    ).toMatch(/Request ID already used for a different workspace creation/)
    expect(await exports.default.listWorkspaces()).toHaveLength(1)

    await exports.default.updateWorkspace(created.workspaceId, {
      requestId: 'update-a',
      name: 'First name',
    })
    const latest = await exports.default.updateWorkspace(created.workspaceId, {
      requestId: 'update-b',
      name: 'Latest name',
    })
    expect(latest.name).toBe('Latest name')
    const replayUpdate = await exports.default.updateWorkspace(created.workspaceId, {
      requestId: 'update-a',
      name: 'First name',
    })
    expect(replayUpdate.name).toBe('Latest name')
    expect(
      await rejection(
        exports.default.updateWorkspace(created.workspaceId, {
          requestId: 'update-a',
          name: 'Mismatch',
        }),
      ),
    ).toMatch(/Request ID already used for a different workspace edit/)

    await exports.default.changeWorkspaceMembers(created.workspaceId, {
      requestId: 'members-a',
      memberIds: [first],
    })
    await exports.default.changeWorkspaceMembers(created.workspaceId, {
      requestId: 'members-b',
      memberIds: [second],
    })
    const replayMembers = await exports.default.changeWorkspaceMembers(created.workspaceId, {
      requestId: 'members-a',
      memberIds: [first],
    })
    expect(replayMembers.members.map((member) => member.agentId)).toEqual([second])

    await exports.default.archiveWorkspace(created.workspaceId, { requestId: 'archive-old' })
    await exports.default.restoreWorkspace(created.workspaceId, { requestId: 'restore-old' })
    const replayArchive = await exports.default.archiveWorkspace(created.workspaceId, {
      requestId: 'archive-old',
    })
    expect(replayArchive.status).toBe('active')
    const replayRestore = await exports.default.restoreWorkspace(created.workspaceId, {
      requestId: 'restore-old',
    })
    expect(replayRestore.status).toBe('active')
    expect((await findWorkspaceById(management, created.workspaceId))?.status).toBe('active')

    await exports.default.archiveWorkspace(created.workspaceId, { requestId: 'archive-new' })
    const delayedRestore = await exports.default.restoreWorkspace(created.workspaceId, {
      requestId: 'restore-old',
    })
    expect(delayedRestore.status).toBe('archived')
    expect((await findWorkspaceById(management, created.workspaceId))?.status).toBe('archived')
  })

  it('rejects unknown workspace IDs before allocating object storage', async () => {
    await seedOnce()
    const unknown = uuidv7()
    const name = workspaceObjectName(unknown)
    expect(await rejection(exports.default.getWorkspace(unknown))).toMatch(/Unknown workspace/)
    expect(
      await rejection(exports.default.updateWorkspace(unknown, { requestId: 'u', name: 'N' })),
    ).toMatch(/Unknown workspace/)
    expect(
      await rejection(
        exports.default.changeWorkspaceMembers(unknown, { requestId: 'm', memberIds: [unknown] }),
      ),
    ).toMatch(/Unknown workspace/)
    expect(await rejection(exports.default.archiveWorkspace(unknown, { requestId: 'a' }))).toMatch(
      /Unknown workspace/,
    )
    expect(await rejection(exports.default.restoreWorkspace(unknown, { requestId: 'r' }))).toMatch(
      /Unknown workspace/,
    )
    expect(await hasStorage(name)).toBe(false)
    expect(await rejection(exports.default.getWorkspace('assistant'))).toMatch(
      /workspaceId must be a lowercase UUID v7/,
    )
  })

  it('rejects dedicated, unknown and inactive agent members without creating a workspace', async () => {
    const { memoryAgentId } = await seedOnce()
    const active = await newAgentId()
    const inactive = await newAgentId()
    await updateAgentStatus(management, { agentId: inactive, status: 'paused' })
    const unknown = uuidv7()
    for (const [memberIds, message] of [
      [[memoryAgentId], /Unknown agent/],
      [[unknown], /Unknown agent/],
      [[inactive], /agent_unavailable/],
    ] as const) {
      expect(
        await rejection(
          exports.default.createWorkspace({
            requestId: `create-${memberIds[0]}`,
            name: 'Rejected',
            memberIds: [...memberIds],
          }),
        ),
      ).toMatch(message)
    }
    expect(await exports.default.listWorkspaces()).toEqual([])

    const workspace = await exports.default.createWorkspace({
      requestId: 'create-active',
      name: 'Active',
      memberIds: [active],
    })
    await exports.default.changeWorkspaceMembers(workspace.workspaceId, {
      requestId: 'members-replay',
      memberIds: [active],
    })
    await updateAgentStatus(management, { agentId: active, status: 'provisioning' })
    const replayedMembers = await exports.default.changeWorkspaceMembers(workspace.workspaceId, {
      requestId: 'members-replay',
      memberIds: [active],
    })
    expect(replayedMembers.members.map((member) => member.agentId)).toEqual([active])
    expect(
      await rejection(
        exports.default.changeWorkspaceMembers(workspace.workspaceId, {
          requestId: 'members-inactive',
          memberIds: [active, inactive],
        }),
      ),
    ).toMatch(/agent_unavailable/)
    expect(
      await rejection(
        exports.default.changeWorkspaceMembers(workspace.workspaceId, {
          requestId: 'members-dedicated',
          memberIds: [memoryAgentId],
        }),
      ),
    ).toMatch(/Unknown agent/)
    expect(
      (await exports.default.getWorkspace(workspace.workspaceId)).members.map((m) => m.agentId),
    ).toEqual([active])
  })

  it('changes other members while an existing member is paused', async () => {
    await seedOnce()
    const kept = await newAgentId()
    const paused = await newAgentId()
    const added = await newAgentId()
    const { workspaceId } = await exports.default.createWorkspace({
      requestId: 'paused-member-create',
      name: 'Paused member',
      memberIds: [kept, paused],
    })
    await updateAgentStatus(management, { agentId: paused, status: 'paused' })
    const grown = await exports.default.changeWorkspaceMembers(workspaceId, {
      requestId: 'paused-member-add',
      memberIds: [kept, paused, added],
    })
    expect(grown.members.map((member) => member.agentId)).toEqual([kept, paused, added])
    const shrunk = await exports.default.changeWorkspaceMembers(workspaceId, {
      requestId: 'paused-member-remove-other',
      memberIds: [paused, added],
    })
    expect(shrunk.members.map((member) => member.agentId)).toEqual([paused, added])
    await exports.default.changeWorkspaceMembers(workspaceId, {
      requestId: 'paused-member-remove',
      memberIds: [added],
    })
    expect(
      await rejection(
        exports.default.changeWorkspaceMembers(workspaceId, {
          requestId: 'paused-member-rejoin',
          memberIds: [added, paused],
        }),
      ),
    ).toMatch(/agent_unavailable/)
  })

  it('refuses a membership edit based on a stale member list', async () => {
    await seedOnce()
    const first = await newAgentId()
    const second = await newAgentId()
    const third = await newAgentId()
    const { workspaceId } = await exports.default.createWorkspace({
      requestId: 'stale-members-create',
      name: 'Stale members',
      memberIds: [first],
    })
    const request = {
      requestId: 'stale-members-first',
      memberIds: [first, second],
      expectedMemberIds: [first],
    }
    await exports.default.changeWorkspaceMembers(workspaceId, request)
    expect(
      await rejection(
        exports.default.changeWorkspaceMembers(workspaceId, {
          requestId: 'stale-members-second',
          memberIds: [first, third],
          expectedMemberIds: [first],
        }),
      ),
    ).toMatch(/workspace_members_changed/)
    const replayed = await exports.default.changeWorkspaceMembers(workspaceId, request)
    expect(replayed.members.map((member) => member.agentId)).toEqual([first, second])
    const reordered = await exports.default.changeWorkspaceMembers(workspaceId, {
      requestId: 'stale-members-third',
      memberIds: [first, second, third],
      expectedMemberIds: [second, first],
    })
    expect(reordered.members.map((member) => member.agentId)).toEqual([first, second, third])
  })

  it('recovers a partial creation and repairs a stale directory projection', async () => {
    await seedOnce()
    const agentId = await newAgentId()
    const request: CreateWorkspaceRequest = {
      requestId: 'partial-create',
      name: 'Partial',
      instructions: 'Recover me',
      memberIds: [agentId],
    }
    const workspaceId = uuidv7()
    await insertWorkspaceDirectory(management, {
      workspaceId,
      objectName: workspaceObjectName(workspaceId),
      name: request.name,
      createRequestId: request.requestId,
      createPayloadJson: stableArgsJson(request),
      createdAt: Date.now(),
    })
    expect((await findWorkspaceById(management, workspaceId))?.status).toBe('creating')
    const listed = await exports.default.listWorkspaces()
    expect(listed.map((workspace) => workspace.workspaceId)).toEqual([workspaceId])
    expect(listed[0]?.status).toBe('active')
    expect((await findWorkspaceById(management, workspaceId))?.status).toBe('active')
    const recovered = await exports.default.createWorkspace(request)
    expect(recovered.workspaceId).toBe(workspaceId)
    expect(recovered.status).toBe('active')
    expect(recovered.instructions).toBe('Recover me')
    expect((await findWorkspaceById(management, workspaceId))?.status).toBe('active')
    expect(await hasStorage(workspaceObjectName(workspaceId))).toBe(true)

    const updated = await exports.default.updateWorkspace(workspaceId, {
      requestId: 'update-projection',
      name: 'Current',
      instructions: 'Authoritative',
    })
    const current = await findWorkspaceById(management, workspaceId)
    if (current === undefined) throw new Error('Missing workspace')
    await projectWorkspaceDirectory(management, {
      workspaceId,
      name: 'Stale',
      instructions: 'Old',
      status: 'archived',
      revision: current.projectionRevision - 1,
      memberIds: [],
      createRequestId: current.createRequestId,
      createPayloadJson: current.createPayloadJson,
      createdAt: current.createdAt,
      updatedAt: current.updatedAt,
      archivedAt: Date.now(),
    })
    expect((await findWorkspaceById(management, workspaceId))?.name).toBe(updated.name)
    await management
      .prepare(
        'UPDATE workspaces SET name = ?, status = ?, member_ids_json = ? WHERE workspace_id = ?',
      )
      .bind('Corrupt', 'archived', '[]', workspaceId)
      .run()
    const healed = await exports.default.getWorkspace(workspaceId)
    expect(healed.name).toBe('Current')
    expect(healed.instructions).toBe('Authoritative')
    expect(healed.status).toBe('active')
    expect(healed.members.map((member) => member.agentId)).toEqual([agentId])
    const directory = await findWorkspaceById(management, workspaceId)
    expect(directory?.name).toBe('Current')
    expect(directory?.status).toBe('active')
    expect(directory?.memberIds).toEqual([agentId])
  })

  it('re-projects a pending directory change when membership replay succeeds', async () => {
    await seedOnce()
    const first = await newAgentId()
    const second = await newAgentId()
    const created = await exports.default.createWorkspace({
      requestId: 'replay-projection-create',
      name: 'Replay projection',
      memberIds: [first],
    })
    const request = {
      requestId: 'replay-projection-members',
      memberIds: [second],
    }
    const updated = await exports.default.changeWorkspaceMembers(created.workspaceId, request)
    expect(updated.members.map((member) => member.agentId)).toEqual([second])
    const before = await findWorkspaceById(management, created.workspaceId)
    if (before === undefined) throw new Error('Missing workspace directory row')
    await management
      .prepare(
        'UPDATE workspaces SET member_ids_json = ?, projection_revision = ? WHERE workspace_id = ?',
      )
      .bind(JSON.stringify([first]), before.projectionRevision - 1, created.workspaceId)
      .run()
    await runInDurableObject(
      env.AGENTS.getByName(workspaceObjectName(created.workspaceId)),
      async (_instance, state) => {
        state.storage.sql.exec(
          'UPDATE kodama_workspace SET projection_pending_revision = revision WHERE id = 1',
        )
      },
    )
    const replayed = await exports.default.changeWorkspaceMembers(created.workspaceId, request)
    expect(replayed.members.map((member) => member.agentId)).toEqual([second])
    const directory = await findWorkspaceById(management, created.workspaceId)
    expect(directory?.memberIds).toEqual([second])
  })

  it('keeps listing workspaces when a projected member is missing', async () => {
    await seedOnce()
    const active = await newAgentId()
    const created = await exports.default.createWorkspace({
      requestId: 'missing-member-create',
      name: 'Missing member',
      memberIds: [active],
    })
    const missing = uuidv7()
    await management
      .prepare('UPDATE workspaces SET member_ids_json = ? WHERE workspace_id = ?')
      .bind(JSON.stringify([active, missing]), created.workspaceId)
      .run()
    const listed = await exports.default.listWorkspaces()
    expect(listed).toHaveLength(1)
    expect(listed[0]?.members).toEqual([
      expect.objectContaining({ agentId: active, status: 'active' }),
      { agentId: missing, displayName: 'Deleted agent', status: 'deleted' },
    ])
  })

  it('survives Durable Object eviction with persisted workspace state', async () => {
    await seedOnce()
    const agentId = await newAgentId()
    const created = await exports.default.createWorkspace({
      requestId: 'evict-create',
      name: 'Persistent',
      instructions: 'Keep this',
      memberIds: [agentId],
    })
    const objectName = workspaceObjectName(created.workspaceId)
    await exports.default.updateWorkspace(created.workspaceId, {
      requestId: 'evict-update',
      name: 'Still persistent',
    })
    await evictDurableObject(env.AGENTS.getByName(objectName))
    const restored = await exports.default.getWorkspace(created.workspaceId)
    expect(restored.name).toBe('Still persistent')
    expect(restored.instructions).toBe('Keep this')
    expect(restored.members.map((member) => member.agentId)).toEqual([agentId])
  })
})
