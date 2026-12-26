import { evictDurableObject, listDurableObjectIds, runInDurableObject } from 'cloudflare:test'
import { env, exports } from 'cloudflare:workers'
import { beforeEach, describe, expect, it } from 'vite-plus/test'
import { openLocalDb } from '../../agent/local-db/local.ts'
import { sendWorkspaceMessage } from '../../agent/local-db/workspace.repository.ts'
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

describe('workspace messages and turns RPC', () => {
  beforeEach(async () => {
    await management.prepare('DELETE FROM workspaces').run()
  })

  async function setup(members: 'single' | 'pair') {
    await seedOnce()
    const first = await newAgentId()
    const second = members === 'pair' ? await newAgentId() : first
    const memberIds = members === 'pair' ? [first, second] : [first]
    const workspace = await exports.default.createWorkspace({
      requestId: `create-${first}`,
      name: 'Room',
      memberIds,
    })
    return { first, second, workspace }
  }

  it('sends addressed messages with mentions and reply targets, and asks for a picker when unaddressed', async () => {
    const { first, second, workspace } = await setup('pair')
    const unaddressed = await exports.default.sendWorkspaceMessage(workspace.workspaceId, {
      requestId: 'send-unaddressed',
      content: 'Hello everyone',
    })
    expect(unaddressed.needsMemberSelection).toBe(true)
    expect(unaddressed.turns).toEqual([])
    expect(unaddressed.message).toMatchObject({
      requestId: 'send-unaddressed',
      actor: { kind: 'operator' },
      content: 'Hello everyone',
      mentions: [],
    })
    expect(unaddressed.message.seq).toBe(1)
    expect(
      await rejection(
        exports.default.updateWorkspace(workspace.workspaceId, {
          requestId: 'send-unaddressed',
          name: 'No',
        }),
      ),
    ).toMatch(/Request ID already used for a different workspace edit/)
    await exports.default.updateWorkspace(workspace.workspaceId, {
      requestId: 'update-shared',
      instructions: 'Keep',
    })
    expect(
      await rejection(
        exports.default.sendWorkspaceMessage(workspace.workspaceId, {
          requestId: 'update-shared',
          content: `Please check @${first}`,
          mentions: [first],
        }),
      ),
    ).toMatch(/Request ID already used for a different workspace edit/)

    const addressed = await exports.default.sendWorkspaceMessage(workspace.workspaceId, {
      requestId: 'send-addressed',
      content: `Please check @${first}`,
      mentions: [first],
      replyToMessageId: unaddressed.message.messageId,
    })
    expect(addressed.needsMemberSelection).toBe(false)
    expect(addressed.message).toMatchObject({
      mentions: [first],
      replyToMessageId: unaddressed.message.messageId,
    })
    expect(addressed.turns).toHaveLength(1)
    expect(addressed.turns[0]).toMatchObject({
      messageId: addressed.message.messageId,
      agentId: first,
      state: 'pending',
      attempt: 1,
    })

    const quoted = await exports.default.sendWorkspaceMessage(workspace.workspaceId, {
      requestId: 'send-quoted',
      content: `@${second} is quoted, not a mention`,
    })
    expect(quoted.needsMemberSelection).toBe(true)
    expect(quoted.turns).toEqual([])

    expect(
      await rejection(
        exports.default.sendWorkspaceMessage(workspace.workspaceId, {
          requestId: 'send-invalid-reply',
          content: 'Reply',
          replyToMessageId: uuidv7(),
        }),
      ),
    ).toMatch(/Unknown workspace message/)

    const timeline = await exports.default.workspaceTimeline(workspace.workspaceId)
    expect(timeline.messages.map((message) => message.seq)).toEqual([1, 2, 3])
    expect(timeline.turns.map((turn) => turn.agentId)).toEqual([first])
  })

  it('auto-reserves the sole member for an unaddressed message', async () => {
    const { first, workspace } = await setup('single')
    const sent = await exports.default.sendWorkspaceMessage(workspace.workspaceId, {
      requestId: 'send-single',
      content: 'Please answer',
    })
    expect(sent.needsMemberSelection).toBe(false)
    expect(sent.turns).toHaveLength(1)
    expect(sent.turns[0]).toMatchObject({ agentId: first, state: 'pending' })
  })
  it('asks for a member when membership changes while the sole target is inferred', async () => {
    await seedOnce()
    const first = await newAgentId()
    const second = await newAgentId()
    const created = await exports.default.createWorkspace({
      requestId: 'send-inferred-race',
      name: 'Inferred race',
      memberIds: [first, second],
    })
    const stub = env.AGENTS.getByName(workspaceObjectName(created.workspaceId))
    const sent = await runInDurableObject(stub, async (_instance, state) =>
      sendWorkspaceMessage(await openLocalDb(state.storage), {
        requestId: 'send-inferred-race-1',
        messageId: uuidv7(),
        payloadHash: '{}',
        content: 'Hello',
        mentions: [],
        replyToMessageId: null,
        targetAgentIds: [first],
        inferredFromMemberIds: [first],
        createdAt: Date.now(),
      }),
    )
    expect(sent.turns).toEqual([])
    expect(sent.needsMemberSelection).toBe(true)
  })

  it('auto-reserves the sole active member for an unaddressed message', async () => {
    const { first, second, workspace } = await setup('pair')
    await updateAgentStatus(management, { agentId: second, status: 'paused' })
    const sent = await exports.default.sendWorkspaceMessage(workspace.workspaceId, {
      requestId: 'send-sole-active',
      content: 'Please answer',
    })
    expect(sent.needsMemberSelection).toBe(false)
    expect(sent.turns).toHaveLength(1)
    expect(sent.turns[0]).toMatchObject({ agentId: first, state: 'pending' })
  })

  it('cancels a removed member turn permanently and keeps it cancelled after re-adding', async () => {
    const { first, second, workspace } = await setup('pair')
    const sent = await exports.default.sendWorkspaceMessage(workspace.workspaceId, {
      requestId: 'send-remove-member',
      content: 'Work',
      mentions: [first],
    })
    const turnId = sent.turns[0]?.turnId
    if (turnId === undefined) throw new Error('Missing turn')
    await exports.default.changeWorkspaceMembers(workspace.workspaceId, {
      requestId: 'remove-first',
      memberIds: [second],
    })
    const removedTimeline = await exports.default.workspaceTimeline(workspace.workspaceId)
    expect(removedTimeline.turns.find((turn) => turn.turnId === turnId)?.state).toBe('cancelled')
    await exports.default.changeWorkspaceMembers(workspace.workspaceId, {
      requestId: 'readd-first',
      memberIds: [first, second],
    })
    const readdedTimeline = await exports.default.workspaceTimeline(workspace.workspaceId)
    expect(readdedTimeline.turns.find((turn) => turn.turnId === turnId)?.state).toBe('cancelled')
  })

  it('deduplicates replayed and concurrent sends across tabs', async () => {
    const { first, workspace } = await setup('pair')
    const request = {
      requestId: 'send-same',
      content: 'Once',
      mentions: [first],
    }
    const firstSend = await exports.default.sendWorkspaceMessage(workspace.workspaceId, request)
    const replay = await exports.default.sendWorkspaceMessage(workspace.workspaceId, request)
    expect(replay.message.messageId).toBe(firstSend.message.messageId)
    expect(replay.message.seq).toBe(firstSend.message.seq)
    expect(replay.turns.map((turn) => turn.turnId)).toEqual(
      firstSend.turns.map((turn) => turn.turnId),
    )

    const concurrentRequest = {
      requestId: 'send-concurrent',
      content: 'Concurrent',
      mentions: [first],
    }
    const [left, right] = await Promise.all([
      exports.default.sendWorkspaceMessage(workspace.workspaceId, concurrentRequest),
      exports.default.sendWorkspaceMessage(workspace.workspaceId, concurrentRequest),
    ])
    expect(left.message.messageId).toBe(right.message.messageId)
    expect(left.turns.map((turn) => turn.turnId)).toEqual(right.turns.map((turn) => turn.turnId))

    expect(
      await rejection(
        exports.default.sendWorkspaceMessage(workspace.workspaceId, {
          ...request,
          content: 'Different',
        }),
      ),
    ).toMatch(/Request ID already used for a different workspace message/)
    const timeline = await exports.default.workspaceTimeline(workspace.workspaceId)
    expect(timeline.messages).toHaveLength(2)
    expect(timeline.turns).toHaveLength(2)
  })

  it('rejects non-member, dedicated, unknown and inactive mentioned agents', async () => {
    const { memoryAgentId } = await seedOnce()
    const member = await newAgentId()
    const nonMember = await newAgentId()
    const inactive = await newAgentId()
    const workspace = await exports.default.createWorkspace({
      requestId: 'create-validation',
      name: 'Validation',
      memberIds: [member, inactive],
    })
    await updateAgentStatus(management, { agentId: inactive, status: 'paused' })
    for (const [agentId, pattern] of [
      [nonMember, /workspace_member_unavailable/],
      [memoryAgentId, /workspace_member_unavailable/],
      [uuidv7(), /workspace_member_unavailable/],
      [inactive, /agent_unavailable/],
    ] as const) {
      expect(
        await rejection(
          exports.default.sendWorkspaceMessage(workspace.workspaceId, {
            requestId: `send-${agentId}`,
            content: 'Mention',
            mentions: [agentId],
          }),
        ),
      ).toMatch(pattern)
    }
  })

  it('stops, retries, archives and restores turns without resurrecting cancelled attempts', async () => {
    const { first, workspace } = await setup('pair')
    const sent = await exports.default.sendWorkspaceMessage(workspace.workspaceId, {
      requestId: 'send-turn',
      content: 'Work',
      mentions: [first],
    })
    const firstTurn = sent.turns[0]
    if (firstTurn === undefined) throw new Error('Missing turn')

    const stopped = await exports.default.stopWorkspace(workspace.workspaceId, {
      turnId: firstTurn.turnId,
    })
    expect(stopped.stoppedTurnIds).toEqual([firstTurn.turnId])
    expect(stopped.turns[0]?.state).toBe('cancelled')
    const stoppedAgain = await exports.default.stopWorkspace(workspace.workspaceId, {
      turnId: firstTurn.turnId,
    })
    expect(stoppedAgain.stoppedTurnIds).toEqual([])
    expect(
      await rejection(exports.default.stopWorkspace(workspace.workspaceId, { turnId: uuidv7() })),
    ).toMatch(/Unknown workspace turn/)

    const retried = await exports.default.retryWorkspaceTurn(workspace.workspaceId, {
      requestId: 'retry-1',
      turnId: firstTurn.turnId,
    })
    expect(retried.turn).toMatchObject({
      messageId: sent.message.messageId,
      agentId: first,
      state: 'pending',
      attempt: 2,
      retryOfTurnId: firstTurn.turnId,
    })
    const retriedReplay = await exports.default.retryWorkspaceTurn(workspace.workspaceId, {
      requestId: 'retry-1',
      turnId: firstTurn.turnId,
    })
    expect(retriedReplay.turn.turnId).toBe(retried.turn.turnId)
    expect(
      await rejection(
        exports.default.retryWorkspaceTurn(workspace.workspaceId, {
          requestId: 'retry-1',
          turnId: retried.turn.turnId,
        }),
      ),
    ).toMatch(/Request ID already used for a different workspace retry/)
    expect(
      await rejection(
        exports.default.retryWorkspaceTurn(workspace.workspaceId, {
          requestId: 'retry-pending',
          turnId: retried.turn.turnId,
        }),
      ),
    ).toMatch(/turn_not_retryable/)
    await exports.default.stopWorkspace(workspace.workspaceId, { turnId: retried.turn.turnId })
    expect(
      await rejection(
        exports.default.retryWorkspaceTurn(workspace.workspaceId, {
          requestId: 'retry-old',
          turnId: firstTurn.turnId,
        }),
      ),
    ).toMatch(/not the latest attempt/)

    const sent2 = await exports.default.sendWorkspaceMessage(workspace.workspaceId, {
      requestId: 'send-turn-2',
      content: 'Second',
      mentions: [first],
    })
    const secondTurn = sent2.turns[0]
    if (secondTurn === undefined) throw new Error('Missing second turn')
    await exports.default.archiveWorkspace(workspace.workspaceId, { requestId: 'archive-turns' })
    const archivedTimeline = await exports.default.workspaceTimeline(workspace.workspaceId)
    expect(archivedTimeline.turns.find((turn) => turn.turnId === secondTurn.turnId)?.state).toBe(
      'cancelled',
    )
    expect(
      await rejection(
        exports.default.sendWorkspaceMessage(workspace.workspaceId, {
          requestId: 'send-archived',
          content: 'No',
          mentions: [first],
        }),
      ),
    ).toMatch(/workspace_unavailable/)
    expect(
      await rejection(
        exports.default.retryWorkspaceTurn(workspace.workspaceId, {
          requestId: 'retry-archived',
          turnId: secondTurn.turnId,
        }),
      ),
    ).toMatch(/workspace_unavailable/)

    await exports.default.restoreWorkspace(workspace.workspaceId, { requestId: 'restore-turns' })
    const restoredTimeline = await exports.default.workspaceTimeline(workspace.workspaceId)
    expect(restoredTimeline.turns.find((turn) => turn.turnId === secondTurn.turnId)?.state).toBe(
      'cancelled',
    )
    const retriedAfterRestore = await exports.default.retryWorkspaceTurn(workspace.workspaceId, {
      requestId: 'retry-after-restore',
      turnId: secondTurn.turnId,
    })
    expect(retriedAfterRestore.turn).toMatchObject({
      state: 'pending',
      attempt: 2,
      retryOfTurnId: secondTurn.turnId,
    })
  })

  it('stops all active turns and persists history, turns and read position across eviction', async () => {
    const { first, workspace } = await setup('pair')
    const firstMessage = await exports.default.sendWorkspaceMessage(workspace.workspaceId, {
      requestId: 'send-all-1',
      content: 'One',
      mentions: [first],
    })
    const secondMessage = await exports.default.sendWorkspaceMessage(workspace.workspaceId, {
      requestId: 'send-all-2',
      content: 'Two',
      mentions: [first],
    })
    const stopped = await exports.default.stopWorkspace(workspace.workspaceId, {})
    expect(new Set(stopped.stoppedTurnIds)).toEqual(
      new Set([firstMessage.turns[0]?.turnId, secondMessage.turns[0]?.turnId]),
    )
    await exports.default.markWorkspaceRead(workspace.workspaceId, { lastReadSeq: 999 })
    const objectName = workspaceObjectName(workspace.workspaceId)
    await evictDurableObject(env.AGENTS.getByName(objectName))
    const timeline = await exports.default.workspaceTimeline(workspace.workspaceId)
    expect(timeline.messages.map((message) => message.content)).toEqual(['One', 'Two'])
    expect(timeline.turns.map((turn) => turn.state)).toEqual(['cancelled', 'cancelled'])
    expect(timeline.readPosition).toBe(2)
    const clamped = await exports.default.markWorkspaceRead(workspace.workspaceId, {
      lastReadSeq: 1,
    })
    expect(clamped.lastReadSeq).toBe(2)
  })

  it('returns only the turns stopped by a stop-all request', async () => {
    const { first, workspace } = await setup('pair')
    const firstSend = await exports.default.sendWorkspaceMessage(workspace.workspaceId, {
      requestId: 'stop-all-only-1',
      content: 'One',
      mentions: [first],
    })
    const secondSend = await exports.default.sendWorkspaceMessage(workspace.workspaceId, {
      requestId: 'stop-all-only-2',
      content: 'Two',
      mentions: [first],
    })
    const firstTurnId = firstSend.turns[0]?.turnId
    const secondTurnId = secondSend.turns[0]?.turnId
    if (firstTurnId === undefined || secondTurnId === undefined) throw new Error('Missing turns')
    await exports.default.stopWorkspace(workspace.workspaceId, { turnId: firstTurnId })
    const stopped = await exports.default.stopWorkspace(workspace.workspaceId, {})
    expect(stopped.stoppedTurnIds).toEqual([secondTurnId])
    expect(stopped.turns.map((turn) => turn.turnId)).toEqual([secondTurnId])
  })

  it('paginates history and returns turns for the page', async () => {
    const { first, workspace } = await setup('pair')
    for (const content of ['First', 'Second', 'Third']) {
      await exports.default.sendWorkspaceMessage(workspace.workspaceId, {
        requestId: `send-page-${content}`,
        content,
        mentions: [first],
      })
    }
    const latest = await exports.default.workspaceTimeline(workspace.workspaceId, { limit: 2 })
    expect(latest.messages.map((message) => message.content)).toEqual(['Second', 'Third'])
    expect(latest.nextBefore).toBe(2)
    expect(latest.turns).toHaveLength(2)
    const older = await exports.default.workspaceTimeline(workspace.workspaceId, {
      limit: 2,
      before: 2,
    })
    expect(older.messages.map((message) => message.content)).toEqual(['First'])
    expect(older.nextBefore).toBeUndefined()
    expect(older.turns).toHaveLength(1)
  })

  it('rejects unknown workspaces for message commands without allocating storage', async () => {
    await seedOnce()
    const unknown = uuidv7()
    const name = workspaceObjectName(unknown)
    expect(
      await rejection(
        exports.default.sendWorkspaceMessage(unknown, { requestId: 'send', content: 'Hi' }),
      ),
    ).toMatch(/Unknown workspace/)
    expect(await rejection(exports.default.stopWorkspace(unknown))).toMatch(/Unknown workspace/)
    expect(
      await rejection(
        exports.default.retryWorkspaceTurn(unknown, { requestId: 'retry', turnId: uuidv7() }),
      ),
    ).toMatch(/Unknown workspace/)
    expect(await rejection(exports.default.workspaceTimeline(unknown))).toMatch(/Unknown workspace/)
    expect(await rejection(exports.default.markWorkspaceRead(unknown, { lastReadSeq: 1 }))).toMatch(
      /Unknown workspace/,
    )
    expect(await hasStorage(name)).toBe(false)
  })
})
