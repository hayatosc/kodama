import {
  evictDurableObject,
  listDurableObjectIds,
  runDurableObjectAlarm,
  runInDurableObject,
} from 'cloudflare:test'
import { env, exports } from 'cloudflare:workers'
import { beforeEach, describe, expect, it, vi } from 'vite-plus/test'
import { stableArgsJson } from '../../lib/stable-args-json.ts'
import { uuidv7 } from '../../lib/uuid.ts'
import {
  WORKSPACE_DIRECTORY_OBJECT_NAME,
  workspaceObjectName,
} from '../../lib/workspace-object-name.ts'
import { decodeWorkspaceEvent, sseFrames } from '../../events.ts'
import {
  isMemoryAgentRequest,
  requestBody,
  textResponse,
  toolCallResponse,
  toolOutputs,
  toolResults,
} from '../../testing/model.ts'
import { management, newAgentId, seedOnce, updateSettings } from '../../testing/management.ts'
import { listAllUsage, updateAgentStatus } from '../../testing/test-db.repository.ts'
import { waitForAnswer } from '../../testing/rpc.ts'
import * as consistency from '../consistency.repository.ts'
import {
  projectWorkspaceDirectory,
  findWorkspaceById,
  insertWorkspaceDirectory,
} from '../workspace.repository.ts'
import { openLocalDb } from '../../agent/local-db/local.ts'
import {
  sendWorkspaceMessage,
  setWorkspaceExtractionEnqueued,
  startWorkspaceTurn,
  workspaceExtractionState,
  workspaceRoute,
} from '../../agent/local-db/workspace.repository.ts'
import { currentSettingsByAgentIds } from '../registry.repository.ts'
import { AgentObject } from '../../agent-object.ts'
import type { CreateWorkspaceRequest, WorkspaceStreamEvent } from '../../protocol.ts'
import { MEMORY_AGENT_NAME } from '../../memory/jobs.ts'
import {
  findMemoryRecordById,
  listActiveRecordContents,
} from '../../memory/store/records.repository.ts'
import { applyOperation } from '../../memory/store/records.service.ts'
import { sourceExtractionCheckpoint } from '../../memory/store/checkpoint.repository.ts'
import { memoryDb } from '../../memory/store/db.ts'

function streamReader(stream: ReadableStream<Uint8Array>) {
  const abort = new AbortController()
  const iterator = sseFrames(stream, abort.signal)
  return {
    async next() {
      const next = await iterator.next()
      if (next.done) throw new Error('Workspace stream ended unexpectedly')
      if (next.value.event !== 'workspace') throw new Error(`Unexpected event ${next.value.event}`)
      const event = decodeWorkspaceEvent(next.value.data)
      if (event === undefined) throw new Error('Invalid workspace frame')
      return event
    },
    async close() {
      abort.abort()
      await iterator.return(undefined)
    },
  }
}

async function waitForTurn(workspaceId: string, turnId: string, state: string): Promise<void> {
  await expect
    .poll(
      async () => {
        const timeline = await exports.default.workspaceTimeline(workspaceId, { limit: 50 })
        return timeline.turns.find((turn) => turn.turnId === turnId)?.state
      },
      { timeout: 15_000 },
    )
    .toBe(state)
}

async function nextSummaryFor(
  reader: ReturnType<typeof streamReader>,
  workspaceId: string,
): Promise<WorkspaceStreamEvent> {
  for (;;) {
    const event = await reader.next()
    if (event.type === 'summary' && event.workspaceId === workspaceId) return event
  }
}

async function resetWorkspaces(): Promise<void> {
  const rows = await management
    .prepare('SELECT workspace_id AS workspaceId FROM workspaces')
    .all<{ workspaceId: string }>()
  for (const row of rows.results) {
    try {
      await exports.default.stopWorkspace(row.workspaceId, {})
    } catch {
      continue
    }
  }
  await management.prepare('DELETE FROM workspaces').run()
}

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
  beforeEach(resetWorkspaces)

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
      `test ${first.slice(-8)}`,
      `test ${second.slice(-8)}`,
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
        revision: 1,
        lastMessageSeq: 0,
        unreadCount: 0,
        working: false,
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
      lastMessageSeq: 0,
      readPosition: 0,
      activeTurnCount: 0,
      membershipGeneration: 1,
      participations: {},
      memberGenerations: {},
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
      {
        agentId: missing,
        displayName: 'Deleted agent',
        status: 'deleted',
        participation: 'normal',
      },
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
  beforeEach(resetWorkspaces)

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

  it('sends addressed messages with mentions and reply targets, and keeps greetings silent', async () => {
    const { first, workspace } = await setup('pair')
    const unaddressed = await exports.default.sendWorkspaceMessage(workspace.workspaceId, {
      requestId: 'send-unaddressed',
      content: 'Hello everyone',
    })
    expect(unaddressed.needsMemberSelection).toBe(false)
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
      content: '了解',
    })
    expect(quoted.needsMemberSelection).toBe(false)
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
        everyone: false,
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

  it('queues a mention when the member resumes before admission', async () => {
    const member = await newAgentId()
    const workspace = await exports.default.createWorkspace({
      requestId: 'create-resume-race',
      name: 'Resume Race',
      memberIds: [member],
    })
    await updateAgentStatus(management, { agentId: member, status: 'paused' })
    const statuses = vi.spyOn(consistency, 'listAgentStatuses').mockImplementation(async () => {
      await updateAgentStatus(management, { agentId: member, status: 'active' })
      return [{ agentId: member, status: 'paused' }]
    })
    try {
      const sent = await exports.default.sendWorkspaceMessage(workspace.workspaceId, {
        requestId: 'send-resume-race',
        content: 'Please answer after resuming.',
        mentions: [member],
      })
      expect(sent.needsMemberSelection).toBe(false)
      expect(sent.turns).toHaveLength(1)
      expect(sent.turns[0]).toMatchObject({ agentId: member, state: 'pending' })
      await exports.default.stopWorkspace(workspace.workspaceId, {})
    } finally {
      statuses.mockRestore()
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

  it('serves history when the directory is unreachable at startup and repairs it later', async () => {
    const { workspace } = await setup('pair')
    const stub = env.AGENTS.getByName(workspaceObjectName(workspace.workspaceId))
    await management
      .prepare('UPDATE workspaces SET last_message_seq = 99 WHERE workspace_id = ?')
      .bind(workspace.workspaceId)
      .run()
    await evictDurableObject(stub)
    const failure = vi.spyOn(env.MANAGEMENT_DB, 'prepare').mockImplementation(() => {
      throw new Error('D1 unavailable')
    })
    try {
      const history = await stub.workspaceHistory({ limit: 10 })
      expect(history.messages).toEqual([])
      expect(failure).toHaveBeenCalled()
    } finally {
      failure.mockRestore()
    }
    expect(await runDurableObjectAlarm(stub)).toBe(true)
    expect((await findWorkspaceById(management, workspace.workspaceId))?.lastMessageSeq).toBe(0)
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

  it('stops only the target and first attempts of later slots in its round', async () => {
    const { first, second, workspace } = await setup('pair')
    const held = Promise.withResolvers<Response>()
    const followHeld = Promise.withResolvers<Response>()
    let calls = 0
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (_input, init) => {
      const requestText = requestBody(init)
      if (isMemoryAgentRequest(requestText)) return textResponse('')
      calls += 1
      return calls === 1 ? await held.promise : await followHeld.promise
    })
    try {
      const sent = await exports.default.sendWorkspaceMessage(workspace.workspaceId, {
        requestId: 'stop-round-slots',
        content: 'Both',
        mentions: [first, second],
      })
      const primary = sent.turns[0]
      const follow = sent.turns[1]
      if (primary === undefined || follow === undefined) throw new Error('Missing turns')
      await waitForTurn(workspace.workspaceId, primary.turnId, 'running')
      const stoppedFollow = await exports.default.stopWorkspace(workspace.workspaceId, {
        turnId: follow.turnId,
      })
      expect(stoppedFollow.stoppedTurnIds).toEqual([follow.turnId])
      const retriedFollow = await exports.default.retryWorkspaceTurn(workspace.workspaceId, {
        requestId: 'retry-follow',
        turnId: follow.turnId,
      })
      expect(retriedFollow.turn).toMatchObject({ attempt: 2, state: 'pending' })
      const stoppedPrimary = await exports.default.stopWorkspace(workspace.workspaceId, {
        turnId: primary.turnId,
      })
      expect(stoppedPrimary.stoppedTurnIds).toEqual([primary.turnId])
      const timeline = await exports.default.workspaceTimeline(workspace.workspaceId, { limit: 1 })
      expect(['pending', 'running']).toContain(
        timeline.turns.find((turn) => turn.turnId === retriedFollow.turn.turnId)?.state,
      )
      expect(
        (await exports.default.stopWorkspace(workspace.workspaceId, { turnId: follow.turnId }))
          .stoppedTurnIds,
      ).toEqual([])
      expect(
        (
          await exports.default.stopWorkspace(workspace.workspaceId, {
            turnId: retriedFollow.turn.turnId,
          })
        ).stoppedTurnIds,
      ).toEqual([retriedFollow.turn.turnId])

      const fresh = await exports.default.sendWorkspaceMessage(workspace.workspaceId, {
        requestId: 'stop-round-fresh',
        content: 'Both again',
        mentions: [first, second],
      })
      const freshPrimary = fresh.turns[0]
      const freshFollow = fresh.turns[1]
      if (freshPrimary === undefined || freshFollow === undefined) throw new Error('Missing turns')
      const stoppedFresh = await exports.default.stopWorkspace(workspace.workspaceId, {
        turnId: freshPrimary.turnId,
      })
      expect(new Set(stoppedFresh.stoppedTurnIds)).toEqual(
        new Set([freshPrimary.turnId, freshFollow.turnId]),
      )
    } finally {
      held.resolve(textResponse('Late reply'))
      followHeld.resolve(textResponse('Late follow'))
      vi.restoreAllMocks()
    }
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

  it('streams lightweight summaries and selected detail with ordered workspace frames', async () => {
    const { first, workspace } = await setup('pair')
    const held = Promise.withResolvers<Response>()
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (_input, init) => {
      const requestText = requestBody(init)
      if (isMemoryAgentRequest(requestText)) return textResponse('')
      return await held.promise
    })
    const summaryStream = await exports.default.subscribeWorkspace(workspace.workspaceId, {
      detail: false,
    })
    const detailStream = await exports.default.subscribeWorkspace(workspace.workspaceId, {
      detail: true,
    })
    const summary = streamReader(summaryStream)
    const detail = streamReader(detailStream)
    try {
      expect(await summary.next()).toMatchObject({
        type: 'summary',
        workspaceId: workspace.workspaceId,
        workspace: { name: 'Room' },
      })
      expect(await detail.next()).toMatchObject({
        type: 'snapshot',
        workspaceId: workspace.workspaceId,
        workspace: { name: 'Room' },
        messages: [],
        turns: [],
        readPosition: 0,
      })
      const sent = await exports.default.sendWorkspaceMessage(workspace.workspaceId, {
        requestId: 'subscribe-send',
        content: 'Hello room',
        mentions: [first],
      })
      const turn = sent.turns[0]
      if (turn === undefined) throw new Error('Missing turn')
      expect(await detail.next()).toMatchObject({
        type: 'message',
        workspaceId: workspace.workspaceId,
        message: { seq: 1, content: 'Hello room', actor: { kind: 'operator' } },
      })
      expect(await detail.next()).toMatchObject({
        type: 'turn',
        workspaceId: workspace.workspaceId,
        turn: { turnId: turn.turnId, state: 'pending' },
      })
      await exports.default.stopWorkspace(workspace.workspaceId, { turnId: turn.turnId })
      const stopped = []
      for (;;) {
        const event = await detail.next()
        stopped.push(event)
        if (
          event.type === 'turn' &&
          event.turn.turnId === turn.turnId &&
          event.turn.state === 'cancelled'
        ) {
          break
        }
      }
      expect(
        stopped
          .filter((event) => event.type === 'turn')
          .every(
            (event) =>
              event.type === 'turn' &&
              (event.turn.state === 'running' || event.turn.state === 'cancelled'),
          ),
      ).toBe(true)
      await exports.default.updateWorkspace(workspace.workspaceId, {
        requestId: 'subscribe-rename',
        name: 'Renamed Room',
        instructions: 'Revised instructions',
      })
      for (;;) {
        const event = await summary.next()
        if (event.type === 'summary' && event.workspace.name === 'Renamed Room') {
          expect(event.workspace).not.toHaveProperty('instructions')
          break
        }
      }
      for (;;) {
        const event = await detail.next()
        if (event.type === 'summary' && event.workspace.name === 'Renamed Room') {
          expect(event.workspace.instructions).toBe('Revised instructions')
          break
        }
      }
      await exports.default.markWorkspaceRead(workspace.workspaceId, { lastReadSeq: 1 })
      // The stopped turn may still project the renamed summary once more.
      let read = await detail.next()
      while (read.type === 'summary') read = await detail.next()
      expect(read).toMatchObject({
        type: 'read',
        workspaceId: workspace.workspaceId,
        readPosition: 1,
      })
    } finally {
      await detail.close()
      await summary.close()
      held.resolve(textResponse('Late reply'))
      fetchSpy.mockRestore()
    }
  })

  it('streams real reply text deltas without tool arguments or thinking', async () => {
    const { first, workspace } = await setup('pair')
    let calls = 0
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (_input, init) => {
      const requestText = requestBody(init)
      if (isMemoryAgentRequest(requestText)) return textResponse('')
      calls += 1
      if (calls === 1) {
        return toolCallResponse({ name: 'memory_search', arguments: { query: 'missing' } })
      }
      return textResponse('Final answer')
    })
    const detailStream = await exports.default.subscribeWorkspace(workspace.workspaceId, {
      detail: true,
    })
    const detail = streamReader(detailStream)
    try {
      expect(await detail.next()).toMatchObject({ type: 'snapshot' })
      const sent = await exports.default.sendWorkspaceMessage(workspace.workspaceId, {
        requestId: 'delta-send',
        content: 'Stream a reply',
        mentions: [first],
      })
      const turn = sent.turns[0]
      if (turn === undefined) throw new Error('Missing turn')
      const deltas: string[] = []
      let completed = false
      for (;;) {
        const event = await detail.next()
        if (event.type === 'turn_delta') deltas.push(event.delta)
        if (
          event.type === 'turn' &&
          event.turn.turnId === turn.turnId &&
          event.turn.state === 'completed'
        ) {
          completed = true
          break
        }
      }
      expect(completed).toBe(true)
      expect(deltas.join('')).toBe('Final answer')
      const timeline = await exports.default.workspaceTimeline(workspace.workspaceId)
      expect(timeline.turns.find((item) => item.turnId === turn.turnId)).toMatchObject({
        state: 'completed',
      })
      expect(
        timeline.turns.find((item) => item.turnId === turn.turnId)?.partialText,
      ).toBeUndefined()
      expect(timeline.messages.find((message) => message.actor.kind === 'agent')).toMatchObject({
        content: 'Final answer',
      })
    } finally {
      await detail.close()
      vi.restoreAllMocks()
    }
  })

  it('replays partial text on reconnect and clears it when stopped', async () => {
    const { first, workspace } = await setup('pair')
    const held = Promise.withResolvers<Response>()
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (_input, init) => {
      const requestText = requestBody(init)
      if (isMemoryAgentRequest(requestText)) return textResponse('')
      return await held.promise
    })
    const detailStream = await exports.default.subscribeWorkspace(workspace.workspaceId, {
      detail: true,
    })
    const detail = streamReader(detailStream)
    try {
      expect(await detail.next()).toMatchObject({ type: 'snapshot' })
      const sent = await exports.default.sendWorkspaceMessage(workspace.workspaceId, {
        requestId: 'partial-send',
        content: 'Stream a reply',
        mentions: [first],
      })
      const turn = sent.turns[0]
      if (turn === undefined) throw new Error('Missing turn')
      await waitForTurn(workspace.workspaceId, turn.turnId, 'running')
      const object = env.AGENTS.getByName(workspaceObjectName(workspace.workspaceId))
      await object.workspaceTurnDelta(turn.turnId, {
        delta: 'Partial',
        offset: 0,
        text: 'Partial',
      })
      let sawDelta = false
      for (;;) {
        const event = await detail.next()
        if (event.type === 'turn_delta' && event.delta === 'Partial') {
          sawDelta = true
          break
        }
      }
      expect(sawDelta).toBe(true)
      const partial = await exports.default.workspaceTimeline(workspace.workspaceId)
      expect(partial.turns.find((item) => item.turnId === turn.turnId)).toMatchObject({
        state: 'running',
        partialText: 'Partial',
      })
      const resumedStream = await exports.default.subscribeWorkspace(workspace.workspaceId, {
        detail: true,
      })
      const resumed = streamReader(resumedStream)
      try {
        const snapshot = await resumed.next()
        if (snapshot.type !== 'snapshot') throw new Error('Expected snapshot')
        expect(snapshot.turns.find((item) => item.turnId === turn.turnId)).toMatchObject({
          state: 'running',
          partialText: 'Partial',
        })
      } finally {
        await resumed.close()
      }
      await exports.default.stopWorkspace(workspace.workspaceId, { turnId: turn.turnId })
      const stopped = await exports.default.workspaceTimeline(workspace.workspaceId)
      expect(stopped.turns.find((item) => item.turnId === turn.turnId)).toMatchObject({
        state: 'cancelled',
      })
      expect(stopped.turns.find((item) => item.turnId === turn.turnId)?.partialText).toBeUndefined()
    } finally {
      await detail.close()
      held.resolve(textResponse('Late answer'))
      vi.restoreAllMocks()
    }
  })

  it('streams directory summaries for new rooms and send, stop and read updates', async () => {
    const { first, workspace } = await setup('pair')
    const held = Promise.withResolvers<Response>()
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (_input, init) => {
      const requestText = requestBody(init)
      if (isMemoryAgentRequest(requestText)) return textResponse('')
      return await held.promise
    })
    const directoryStream = await exports.default.subscribeWorkspaceDirectory()
    const directory = streamReader(directoryStream)
    try {
      expect(await directory.next()).toMatchObject({ type: 'list' })
      const created = await exports.default.createWorkspace({
        requestId: 'directory-create',
        name: 'Second Room',
        memberIds: [first],
      })
      expect(await nextSummaryFor(directory, created.workspaceId)).toMatchObject({
        type: 'summary',
        workspaceId: created.workspaceId,
        workspace: {
          name: 'Second Room',
          revision: expect.any(Number),
          lastMessageSeq: 0,
          unreadCount: 0,
          working: false,
        },
      })
      const sent = await exports.default.sendWorkspaceMessage(workspace.workspaceId, {
        requestId: 'directory-send',
        content: 'Update directory',
        mentions: [first],
      })
      const turn = sent.turns[0]
      if (turn === undefined) throw new Error('Missing turn')
      const afterSend = await nextSummaryFor(directory, workspace.workspaceId)
      expect(afterSend).toMatchObject({
        type: 'summary',
        workspaceId: workspace.workspaceId,
        workspace: { lastMessageSeq: 1, unreadCount: 1, working: true },
      })
      await exports.default.stopWorkspace(workspace.workspaceId, { turnId: turn.turnId })
      const afterStop = await nextSummaryFor(directory, workspace.workspaceId)
      expect(afterStop).toMatchObject({
        type: 'summary',
        workspaceId: workspace.workspaceId,
        workspace: { working: false },
      })
      await exports.default.markWorkspaceRead(workspace.workspaceId, { lastReadSeq: 1 })
      const afterRead = await nextSummaryFor(directory, workspace.workspaceId)
      expect(afterRead).toMatchObject({
        type: 'summary',
        workspaceId: workspace.workspaceId,
        workspace: { unreadCount: 0, lastMessageSeq: 1 },
      })
      if (afterRead.type !== 'summary') throw new Error('Expected summary')
      const latest = afterRead.workspace
      const directoryObject = env.AGENTS.getByName(WORKSPACE_DIRECTORY_OBJECT_NAME)
      await directoryObject.publishWorkspaceSummary({
        ...latest,
        name: 'Stale name',
        revision: latest.revision - 1,
      })
      await directoryObject.publishWorkspaceSummary({
        ...latest,
        name: 'Fresh name',
        revision: latest.revision + 1,
      })
      const fresh = await nextSummaryFor(directory, workspace.workspaceId)
      expect(fresh).toMatchObject({
        type: 'summary',
        workspaceId: workspace.workspaceId,
        workspace: { name: 'Fresh name' },
      })
      if (fresh.type !== 'summary') throw new Error('Expected summary')
      const concurrentLatest = fresh.workspace
      await Promise.all([
        directoryObject.publishWorkspaceSummary({
          ...concurrentLatest,
          name: 'Concurrent high',
          revision: concurrentLatest.revision + 2,
        }),
        directoryObject.publishWorkspaceSummary({
          ...concurrentLatest,
          name: 'Concurrent low',
          revision: concurrentLatest.revision + 1,
        }),
      ])
      let concurrent = await nextSummaryFor(directory, workspace.workspaceId)
      while (concurrent.type === 'summary' && concurrent.workspace.name !== 'Concurrent high') {
        concurrent = await nextSummaryFor(directory, workspace.workspaceId)
      }
      expect(concurrent).toMatchObject({
        type: 'summary',
        workspaceId: workspace.workspaceId,
        workspace: { name: 'Concurrent high' },
      })
      await directoryObject.publishWorkspaceSummary({
        ...concurrentLatest,
        name: 'After concurrent',
        revision: concurrentLatest.revision + 3,
      })
      expect(await nextSummaryFor(directory, workspace.workspaceId)).toMatchObject({
        type: 'summary',
        workspaceId: workspace.workspaceId,
        workspace: { name: 'After concurrent' },
      })
    } finally {
      await directory.close()
      held.resolve(textResponse('Late reply'))
      vi.restoreAllMocks()
    }
  })

  it('persists participation per membership and exposes it in views and directory', async () => {
    const { first, second, workspace } = await setup('pair')
    expect(workspace.members.map((member) => member.participation)).toEqual(['normal', 'normal'])
    const updated = await exports.default.setWorkspaceMemberParticipation(workspace.workspaceId, {
      requestId: 'participation-1',
      agentId: first,
      participation: 'quiet',
    })
    expect(updated.members.find((member) => member.agentId === first)?.participation).toBe('quiet')
    const replay = await exports.default.setWorkspaceMemberParticipation(workspace.workspaceId, {
      requestId: 'participation-1',
      agentId: first,
      participation: 'quiet',
    })
    expect(replay.members.find((member) => member.agentId === first)?.participation).toBe('quiet')
    expect(
      await rejection(
        exports.default.setWorkspaceMemberParticipation(workspace.workspaceId, {
          requestId: 'participation-1',
          agentId: first,
          participation: 'proactive',
        }),
      ),
    ).toMatch(/Request ID already used/)
    await evictDurableObject(env.AGENTS.getByName(workspaceObjectName(workspace.workspaceId)))
    expect(
      (await exports.default.getWorkspace(workspace.workspaceId)).members.find(
        (member) => member.agentId === first,
      )?.participation,
    ).toBe('quiet')
    const other = await exports.default.createWorkspace({
      requestId: 'participation-other',
      name: 'Other Room',
      memberIds: [first, second],
    })
    expect(other.members.find((member) => member.agentId === first)?.participation).toBe('normal')
    expect(
      (await exports.default.listWorkspaces())
        .find((item) => item.workspaceId === workspace.workspaceId)
        ?.members.find((member) => member.agentId === first)?.participation,
    ).toBe('quiet')
    expect(
      await rejection(
        exports.default.setWorkspaceMemberParticipation(workspace.workspaceId, {
          requestId: 'participation-missing',
          agentId: uuidv7(),
          participation: 'normal',
        }),
      ),
    ).toMatch(/workspace_member_unavailable/)
    await exports.default.archiveWorkspace(workspace.workspaceId, {
      requestId: 'participation-archive',
    })
    expect(
      await rejection(
        exports.default.setWorkspaceMemberParticipation(workspace.workspaceId, {
          requestId: 'participation-archived',
          agentId: first,
          participation: 'normal',
        }),
      ),
    ).toMatch(/workspace_unavailable/)
  })

  it('deduplicates mentions in order and applies reply precedence', async () => {
    const first = await newAgentId()
    const second = await newAgentId()
    const third = await newAgentId()
    const workspace = await exports.default.createWorkspace({
      requestId: 'routing-create',
      name: 'Routing Room',
      memberIds: [first, second, third],
    })
    const sent = await exports.default.sendWorkspaceMessage(workspace.workspaceId, {
      requestId: 'routing-mentions',
      content: 'Please answer',
      mentions: [second, first, second],
    })
    expect(sent.turns.map((turn) => turn.agentId)).toEqual([second, first])
    expect(sent.message.mentions).toEqual([second, first])
    await exports.default.stopWorkspace(workspace.workspaceId, {})

    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (_input, init) => {
      const requestText = requestBody(init)
      if (isMemoryAgentRequest(requestText)) return textResponse('')
      return textResponse('Agent reply')
    })
    try {
      const thirdSend = await exports.default.sendWorkspaceMessage(workspace.workspaceId, {
        requestId: 'routing-third',
        content: 'Third answer',
        mentions: [third],
      })
      const thirdTurn = thirdSend.turns[0]
      if (thirdTurn === undefined) throw new Error('Missing third turn')
      await waitForTurn(workspace.workspaceId, thirdTurn.turnId, 'completed')
      const thirdMessage = (
        await exports.default.workspaceTimeline(workspace.workspaceId)
      ).messages.find(
        (message) => message.actor.kind === 'agent' && message.actor.agentId === third,
      )
      if (thirdMessage === undefined) throw new Error('Missing agent message')
      const explicit = await exports.default.sendWorkspaceMessage(workspace.workspaceId, {
        requestId: 'routing-explicit-wins',
        content: 'Explicit wins',
        mentions: [second],
        replyToMessageId: thirdMessage.messageId,
      })
      expect(explicit.turns.map((turn) => turn.agentId)).toEqual([second])
      await exports.default.stopWorkspace(workspace.workspaceId, {})
      const reply = await exports.default.sendWorkspaceMessage(workspace.workspaceId, {
        requestId: 'routing-reply',
        content: 'Reply without mention',
        replyToMessageId: thirdMessage.messageId,
      })
      expect(reply.turns.map((turn) => turn.agentId)).toEqual([third])
      await exports.default.stopWorkspace(workspace.workspaceId, {})
      await exports.default.changeWorkspaceMembers(workspace.workspaceId, {
        requestId: 'routing-remove-third',
        memberIds: [first, second],
      })
      expect(
        await rejection(
          exports.default.sendWorkspaceMessage(workspace.workspaceId, {
            requestId: 'routing-reply-removed',
            content: 'Reply to removed',
            replyToMessageId: thirdMessage.messageId,
          }),
        ),
      ).toMatch(/workspace_member_unavailable/)
    } finally {
      fetchSpy.mockRestore()
    }
  })

  it('expands everyone at send time and excludes mentioned-only from ordinary routing', async () => {
    const first = await newAgentId()
    const second = await newAgentId()
    const third = await newAgentId()
    const workspace = await exports.default.createWorkspace({
      requestId: 'everyone-create',
      name: 'Everyone Room',
      memberIds: [first, second, third],
    })
    await exports.default.setWorkspaceMemberParticipation(workspace.workspaceId, {
      requestId: 'everyone-third',
      agentId: third,
      participation: 'mentioned',
    })
    const all = await exports.default.sendWorkspaceMessage(workspace.workspaceId, {
      requestId: 'everyone-send',
      content: 'Update everyone',
      everyone: true,
    })
    expect(all.message.everyone).toBe(true)
    expect(all.turns.map((turn) => turn.agentId)).toEqual([first, second, third])
    await exports.default.stopWorkspace(workspace.workspaceId, {})
    await updateAgentStatus(management, { agentId: second, status: 'paused' })
    const all2 = await exports.default.sendWorkspaceMessage(workspace.workspaceId, {
      requestId: 'everyone-send-2',
      content: 'Update active',
      everyone: true,
    })
    expect(all2.turns.map((turn) => turn.agentId)).toEqual([first, third])
    await exports.default.stopWorkspace(workspace.workspaceId, {})
    await updateAgentStatus(management, { agentId: second, status: 'active' })
    const fourth = await newAgentId()
    await exports.default.changeWorkspaceMembers(workspace.workspaceId, {
      requestId: 'everyone-add-fourth',
      memberIds: [first, second, third, fourth],
    })
    const timeline = await exports.default.workspaceTimeline(workspace.workspaceId)
    expect(
      timeline.turns
        .filter((turn) => turn.messageId === all2.message.messageId)
        .map((turn) => turn.agentId),
    ).toEqual([first, third])
    const ordinary = await exports.default.sendWorkspaceMessage(workspace.workspaceId, {
      requestId: 'everyone-ordinary',
      content: 'Hello',
    })
    expect(ordinary.turns).toEqual([])
    expect(ordinary.needsMemberSelection).toBe(false)
    await exports.default.setWorkspaceMemberParticipation(workspace.workspaceId, {
      requestId: 'everyone-fourth',
      agentId: fourth,
      participation: 'mentioned',
    })
    await updateAgentStatus(management, { agentId: second, status: 'paused' })
    const auto = await exports.default.sendWorkspaceMessage(workspace.workspaceId, {
      requestId: 'everyone-auto',
      content: 'Hello again',
    })
    expect(auto.turns.map((turn) => turn.agentId)).toEqual([first])
    await exports.default.stopWorkspace(workspace.workspaceId, {})
    expect(
      await rejection(
        exports.default.sendWorkspaceMessage(workspace.workspaceId, {
          requestId: 'everyone-invalid',
          content: 'Invalid',
          mentions: [first],
          everyone: true,
        }),
      ),
    ).toMatch(/cannot be combined/)
  })

  it('serializes a round in slot order and continues after a member failure', async () => {
    const { first, second, workspace } = await setup('pair')
    let calls = 0
    const bodies: string[] = []
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (_input, init) => {
      const requestText = requestBody(init)
      if (isMemoryAgentRequest(requestText)) return textResponse('')
      calls += 1
      bodies.push(requestBody(init))
      return textResponse(calls === 1 ? 'First answer' : 'Second answer')
    })
    try {
      const sent = await exports.default.sendWorkspaceMessage(workspace.workspaceId, {
        requestId: 'ordered-round',
        content: 'Please both answer',
        mentions: [first, second],
      })
      const [firstTurn, secondTurn] = sent.turns
      if (firstTurn === undefined || secondTurn === undefined) throw new Error('Missing turns')
      await waitForTurn(workspace.workspaceId, firstTurn.turnId, 'completed')
      await waitForTurn(workspace.workspaceId, secondTurn.turnId, 'completed')
      expect(calls).toBe(2)
      expect(bodies[1]).toContain('First answer')
      const timeline = await exports.default.workspaceTimeline(workspace.workspaceId)
      expect(
        timeline.messages
          .filter((message) => message.actor.kind === 'agent')
          .map((message) => message.content),
      ).toEqual(['First answer', 'Second answer'])
      calls = 0
      vi.mocked(fetch).mockImplementation(async (_input, init) => {
        const requestText = requestBody(init)
        if (isMemoryAgentRequest(requestText)) return textResponse('')
        calls += 1
        if (calls === 1) return new Response('fail', { status: 400 })
        return textResponse('Recovered')
      })
      const failedRound = await exports.default.sendWorkspaceMessage(workspace.workspaceId, {
        requestId: 'failed-round',
        content: 'Try again',
        mentions: [first, second],
      })
      const [failedFirst, recoveredSecond] = failedRound.turns
      if (failedFirst === undefined || recoveredSecond === undefined) {
        throw new Error('Missing round turns')
      }
      await waitForTurn(workspace.workspaceId, failedFirst.turnId, 'failed')
      await waitForTurn(workspace.workspaceId, recoveredSecond.turnId, 'completed')
      const after = await exports.default.workspaceTimeline(workspace.workspaceId)
      expect(after.messages.filter((message) => message.actor.kind === 'agent')).toHaveLength(3)
      expect(after.messages.at(-1)).toMatchObject({ content: 'Recovered' })
    } finally {
      fetchSpy.mockRestore()
    }
  })

  it('resumes pending round slots after eviction and fails the interrupted running slot', async () => {
    const { first, second, workspace } = await setup('pair')
    let calls = 0
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (_input, init) => {
      const requestText = requestBody(init)
      if (isMemoryAgentRequest(requestText)) return textResponse('')
      calls += 1
      return textResponse('Second after eviction')
    })
    const objectName = workspaceObjectName(workspace.workspaceId)
    const [firstTurnId, secondTurnId] = await runInDurableObject(
      env.AGENTS.getByName(objectName),
      async (_, state) => {
        const local = await openLocalDb(state.storage)
        const sent = sendWorkspaceMessage(local, {
          requestId: 'evict-round',
          messageId: uuidv7(),
          payloadHash: 'evict-round',
          content: 'Answer both',
          mentions: [first, second],
          everyone: false,
          replyToMessageId: null,
          targetAgentIds: [first, second],
          createdAt: Date.now(),
        })
        const [firstTurn, secondTurn] = sent.turns
        if (firstTurn === undefined || secondTurn === undefined) throw new Error('Missing turns')
        startWorkspaceTurn(local, firstTurn.turnId, Date.now())
        return [firstTurn.turnId, secondTurn.turnId] as const
      },
    )
    await evictDurableObject(env.AGENTS.getByName(objectName))
    await waitForTurn(workspace.workspaceId, firstTurnId, 'failed')
    await waitForTurn(workspace.workspaceId, secondTurnId, 'completed')
    expect(calls).toBe(1)
    const timeline = await exports.default.workspaceTimeline(workspace.workspaceId)
    expect(timeline.turns.find((turn) => turn.turnId === firstTurnId)?.error).toContain(
      'workspace_turn_interrupted',
    )
    expect(timeline.messages.at(-1)).toMatchObject({ content: 'Second after eviction' })
    fetchSpy.mockRestore()
  })

  it('stops every remaining slot of the same round when stopping one turn', async () => {
    const { first, second, workspace } = await setup('pair')
    const held = Promise.withResolvers<Response>()
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (_input, init) => {
      const requestText = requestBody(init)
      if (isMemoryAgentRequest(requestText)) return textResponse('')
      return await held.promise
    })
    try {
      const sent = await exports.default.sendWorkspaceMessage(workspace.workspaceId, {
        requestId: 'stop-round-send',
        content: 'Both answer',
        mentions: [first, second],
      })
      const [firstTurn, secondTurn] = sent.turns
      if (firstTurn === undefined || secondTurn === undefined) throw new Error('Missing turns')
      await expect
        .poll(async () => {
          const timeline = await exports.default.workspaceTimeline(workspace.workspaceId)
          return timeline.turns.find((turn) => turn.turnId === firstTurn.turnId)?.state
        })
        .toBe('running')
      const stopped = await exports.default.stopWorkspace(workspace.workspaceId, {
        turnId: firstTurn.turnId,
      })
      expect(new Set(stopped.stoppedTurnIds)).toEqual(
        new Set([firstTurn.turnId, secondTurn.turnId]),
      )
      const timeline = await exports.default.workspaceTimeline(workspace.workspaceId)
      expect(
        timeline.turns
          .filter((turn) => turn.messageId === sent.message.messageId)
          .map((turn) => turn.state),
      ).toEqual(['cancelled', 'cancelled'])
    } finally {
      held.resolve(textResponse('Late'))
      vi.restoreAllMocks()
    }
  })

  it('treats a delayed stop of an already settled turn as a no-op for retries', async () => {
    const { first, workspace } = await setup('pair')
    const held = Promise.withResolvers<Response>()
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (_input, init) => {
      const requestText = requestBody(init)
      if (isMemoryAgentRequest(requestText)) return textResponse('')
      return await held.promise
    })
    try {
      const sent = await exports.default.sendWorkspaceMessage(workspace.workspaceId, {
        requestId: 'stale-stop-send',
        content: 'Answer once',
        mentions: [first],
      })
      const firstTurn = sent.turns[0]
      if (firstTurn === undefined) throw new Error('Missing turn')
      await expect
        .poll(async () => {
          const timeline = await exports.default.workspaceTimeline(workspace.workspaceId)
          return timeline.turns.find((turn) => turn.turnId === firstTurn.turnId)?.state
        })
        .toBe('running')
      await exports.default.stopWorkspace(workspace.workspaceId, { turnId: firstTurn.turnId })
      const retried = await exports.default.retryWorkspaceTurn(workspace.workspaceId, {
        requestId: 'stale-stop-retry',
        turnId: firstTurn.turnId,
      })
      const oldStop = await exports.default.stopWorkspace(workspace.workspaceId, {
        turnId: firstTurn.turnId,
      })
      expect(oldStop.stoppedTurnIds).toEqual([])
      const timeline = await exports.default.workspaceTimeline(workspace.workspaceId)
      const retryState = timeline.turns.find((turn) => turn.turnId === retried.turn.turnId)?.state
      expect(retryState === 'pending' || retryState === 'running').toBe(true)
      await exports.default.stopWorkspace(workspace.workspaceId, { turnId: retried.turn.turnId })
    } finally {
      held.resolve(textResponse('Late'))
      vi.restoreAllMocks()
    }
  })

  it('keeps legacy send replay compatible without an explicit everyone flag', async () => {
    const { first, workspace } = await setup('pair')
    const request = {
      requestId: 'legacy-send',
      content: 'Legacy payload',
      mentions: [first],
    }
    const sent = await exports.default.sendWorkspaceMessage(workspace.workspaceId, request)
    await exports.default.stopWorkspace(workspace.workspaceId, {})
    const replay = await exports.default.sendWorkspaceMessage(workspace.workspaceId, {
      ...request,
      everyone: false,
    })
    expect(replay.message.messageId).toBe(sent.message.messageId)
    expect(replay.turns.map((turn) => turn.turnId)).toEqual(sent.turns.map((turn) => turn.turnId))
    expect(
      await rejection(
        exports.default.sendWorkspaceMessage(workspace.workspaceId, {
          requestId: request.requestId,
          content: request.content,
          everyone: true,
        }),
      ),
    ).toMatch(/Request ID already used/)
  })

  it('drops unavailable members from explicit mentions and never substitutes a reply target', async () => {
    const first = await newAgentId()
    const second = await newAgentId()
    const third = await newAgentId()
    const workspace = await exports.default.createWorkspace({
      requestId: 'mixed-create',
      name: 'Mixed Room',
      memberIds: [first, second, third],
    })
    await updateAgentStatus(management, { agentId: second, status: 'paused' })
    const sent = await exports.default.sendWorkspaceMessage(workspace.workspaceId, {
      requestId: 'mixed-send',
      content: 'Answer all explicit',
      mentions: [first, second, third],
    })
    expect(sent.turns.map((turn) => turn.agentId)).toEqual([first, third])
    await exports.default.stopWorkspace(workspace.workspaceId, {})
    expect(
      await rejection(
        exports.default.sendWorkspaceMessage(workspace.workspaceId, {
          requestId: 'mixed-single-inactive',
          content: 'Only inactive',
          mentions: [second],
        }),
      ),
    ).toMatch(/agent_unavailable/)
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (_input, init) => {
      const requestText = requestBody(init)
      if (isMemoryAgentRequest(requestText)) return textResponse('')
      return textResponse('Agent post')
    })
    try {
      const posted = await exports.default.sendWorkspaceMessage(workspace.workspaceId, {
        requestId: 'mixed-post',
        content: 'Post',
        mentions: [first],
      })
      const turn = posted.turns[0]
      if (turn === undefined) throw new Error('Missing turn')
      await waitForTurn(workspace.workspaceId, turn.turnId, 'completed')
      const timeline = await exports.default.workspaceTimeline(workspace.workspaceId)
      const agentMessage = timeline.messages.find((message) => message.actor.kind === 'agent')
      if (agentMessage === undefined) throw new Error('Missing agent message')
      await updateAgentStatus(management, { agentId: first, status: 'paused' })
      expect(
        await rejection(
          exports.default.sendWorkspaceMessage(workspace.workspaceId, {
            requestId: 'mixed-reply-unavailable',
            content: 'Reply to paused',
            replyToMessageId: agentMessage.messageId,
          }),
        ),
      ).toMatch(/agent_unavailable/)
      const after = await exports.default.workspaceTimeline(workspace.workspaceId)
      expect(after.turns.filter((item) => item.messageId === agentMessage.messageId)).toHaveLength(
        0,
      )
    } finally {
      vi.restoreAllMocks()
    }
  })

  it('routes ordinary questions through the selector and lets the optional contributor decline', async () => {
    const first = await newAgentId()
    const second = await newAgentId()
    const third = await newAgentId()
    await updateSettings(first, { systemPrompt: 'PERSONAL_SECRET_PROMPT' })
    await updateSettings(second, { description: 'Research specialist' })
    await updateSettings(third, { description: 'Reviewer' })
    const bodies: string[] = []
    let calls = 0
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (_input, init) => {
      const requestText = requestBody(init)
      if (isMemoryAgentRequest(requestText)) return textResponse('')
      calls += 1
      bodies.push(requestBody(init))
      if (calls === 1) {
        return textResponse(JSON.stringify({ primaryAgentId: second, optionalAgentId: third }))
      }
      if (calls === 2) return textResponse('Primary answer')
      return textResponse('[[no_add]]')
    })
    const workspace = await exports.default.createWorkspace({
      requestId: 'selector-create',
      name: 'Selector Room',
      instructions: 'Keep the room concise.',
      memberIds: [first, second, third],
    })
    try {
      const file = await exports.default.uploadWorkspaceFile(workspace.workspaceId, {
        requestId: 'selector-file',
        filename: 'budget.csv',
        mediaType: 'text/csv',
        bytes: new TextEncoder().encode('item,cost'),
      })
      await exports.default.sendWorkspaceMessage(workspace.workspaceId, {
        requestId: 'selector-send',
        content: 'What should we research next?',
        fileIds: [file.fileId],
      })
      await expect
        .poll(
          async () => (await exports.default.workspaceTimeline(workspace.workspaceId)).turns.length,
          { timeout: 10_000 },
        )
        .toBe(2)
      const planned = await exports.default.workspaceTimeline(workspace.workspaceId)
      const primaryTurn = planned.turns.find((turn) => turn.slot === 0)
      const optionalTurn = planned.turns.find((turn) => turn.slot === 1)
      if (primaryTurn === undefined || optionalTurn === undefined) throw new Error('Missing turns')
      await waitForTurn(workspace.workspaceId, primaryTurn.turnId, 'completed')
      await waitForTurn(workspace.workspaceId, optionalTurn.turnId, 'completed')
      expect(calls).toBe(3)
      const selectorBody = bodies[0] ?? ''
      expect(selectorBody).toContain('routing selector')
      expect(selectorBody).toContain('Research specialist')
      expect(selectorBody).toContain('Reviewer')
      expect(selectorBody).toContain('What should we research next?')
      expect(selectorBody).toContain('budget.csv')
      expect(selectorBody).toContain('Selector Room')
      expect(selectorBody).toContain('Weight participation')
      expect(selectorBody).toContain('\\"participation\\":\\"normal\\"')
      expect(selectorBody).not.toContain('PERSONAL_SECRET_PROMPT')
      expect(bodies[2]).toContain('Primary answer')
      expect(bodies[2]).toContain('[[no_add]]')
      const timeline = await exports.default.workspaceTimeline(workspace.workspaceId)
      expect(timeline.messages.filter((message) => message.actor.kind === 'agent')).toMatchObject([
        { actor: { agentId: second }, content: 'Primary answer' },
      ])
      expect(timeline.turns.find((turn) => turn.turnId === optionalTurn.turnId)).toMatchObject({
        state: 'completed',
        declined: true,
      })
      expect(timeline.turns.find((turn) => turn.turnId === optionalTurn.turnId)?.optional).toBe(
        true,
      )
      const usageCounts = await Promise.all(
        [first, second, third].map((agentId) =>
          runInDurableObject(env.AGENTS.getByName(agentId), async (_, state) =>
            listAllUsage((await openLocalDb(state.storage)).sql),
          ),
        ),
      )
      expect(usageCounts[0]).toHaveLength(1)
      expect(usageCounts[0]?.[0]).toMatchObject({ chargedAgentId: first, actorKind: 'system' })
      expect(usageCounts[1]).toHaveLength(1)
      expect(usageCounts[1]?.[0]).toMatchObject({ chargedAgentId: second, actorKind: 'user' })
      expect(usageCounts[2]).toHaveLength(1)
      expect(usageCounts[2]?.[0]).toMatchObject({ chargedAgentId: third, actorKind: 'user' })
    } finally {
      await exports.default.stopWorkspace(workspace.workspaceId, {})
      vi.restoreAllMocks()
    }
  })

  it('falls back to a deterministic primary when the selector is invalid or times out', async () => {
    const first = await newAgentId()
    const second = await newAgentId()
    let calls = 0
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (_input, init) => {
      const requestText = requestBody(init)
      if (isMemoryAgentRequest(requestText)) return textResponse('')
      calls += 1
      if (calls === 1) return textResponse('not-json')
      return textResponse('Fallback answer')
    })
    const invalid = await exports.default.createWorkspace({
      requestId: 'selector-invalid-create',
      name: 'Fallback Room',
      memberIds: [first, second],
    })
    try {
      await exports.default.sendWorkspaceMessage(invalid.workspaceId, {
        requestId: 'selector-invalid-send',
        content: 'Please investigate this carefully.',
      })
      await expect
        .poll(
          async () => (await exports.default.workspaceTimeline(invalid.workspaceId)).turns.length,
          { timeout: 10_000 },
        )
        .toBe(1)
      const planned = await exports.default.workspaceTimeline(invalid.workspaceId)
      const turn = planned.turns[0]
      if (turn === undefined) throw new Error('Missing turn')
      expect(turn.agentId).toBe(first)
      await waitForTurn(invalid.workspaceId, turn.turnId, 'completed')
      expect(calls).toBe(2)
      const timeline = await exports.default.workspaceTimeline(invalid.workspaceId)
      expect(timeline.messages.filter((message) => message.actor.kind === 'agent')).toMatchObject([
        { actor: { agentId: first }, content: 'Fallback answer' },
      ])
    } finally {
      await exports.default.stopWorkspace(invalid.workspaceId, {})
      vi.restoreAllMocks()
    }

    calls = 0
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (_input, init) => {
      const requestText = requestBody(init)
      if (isMemoryAgentRequest(requestText)) return textResponse('')
      calls += 1
      if (calls === 1) {
        return await new Promise<Response>((_resolve, reject) => {
          const abort = () => reject(new DOMException('Aborted', 'AbortError'))
          if (init?.signal?.aborted) abort()
          else init?.signal?.addEventListener('abort', abort, { once: true })
        })
      }
      return textResponse('After timeout')
    })
    const timeout = await exports.default.createWorkspace({
      requestId: 'selector-timeout-create',
      name: 'Timeout Room',
      memberIds: [first, second],
    })
    try {
      await exports.default.sendWorkspaceMessage(timeout.workspaceId, {
        requestId: 'selector-timeout-send',
        content: 'Please investigate timeout handling.',
      })
      await expect
        .poll(
          async () => (await exports.default.workspaceTimeline(timeout.workspaceId)).turns.length,
          { timeout: 30_000 },
        )
        .toBe(1)
      const timeline = await exports.default.workspaceTimeline(timeout.workspaceId)
      const turn = timeline.turns[0]
      if (turn === undefined) throw new Error('Missing turn')
      expect(turn.agentId).toBe(first)
      await waitForTurn(timeout.workspaceId, turn.turnId, 'completed')
      expect(calls).toBe(2)
    } finally {
      await exports.default.stopWorkspace(timeout.workspaceId, {})
      vi.restoreAllMocks()
    }
  }, 60_000)

  it('keeps acknowledgements silent and bypasses the selector for explicit and everyone requests', async () => {
    const first = await newAgentId()
    const second = await newAgentId()
    const bodies: string[] = []
    let calls = 0
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (_input, init) => {
      const requestText = requestBody(init)
      if (isMemoryAgentRequest(requestText)) return textResponse('')
      calls += 1
      bodies.push(requestBody(init))
      return textResponse('Reply')
    })
    const workspace = await exports.default.createWorkspace({
      requestId: 'bypass-create',
      name: 'Bypass Room',
      memberIds: [first, second],
    })
    try {
      const ack = await exports.default.sendWorkspaceMessage(workspace.workspaceId, {
        requestId: 'bypass-ack',
        content: 'ありがとう',
      })
      expect(ack.turns).toEqual([])
      expect(ack.needsMemberSelection).toBe(false)
      const greeting = await exports.default.sendWorkspaceMessage(workspace.workspaceId, {
        requestId: 'bypass-greeting',
        content: 'Hello everyone',
      })
      expect(greeting.turns).toEqual([])
      expect(calls).toBe(0)
      const explicit = await exports.default.sendWorkspaceMessage(workspace.workspaceId, {
        requestId: 'bypass-explicit',
        content: 'Please answer explicitly',
        mentions: [first],
      })
      expect(explicit.turns).toHaveLength(1)
      await waitForTurn(workspace.workspaceId, explicit.turns[0]?.turnId ?? '', 'completed')
      expect(calls).toBe(1)
      expect(bodies[0]).not.toContain('routing selector')
      const all = await exports.default.sendWorkspaceMessage(workspace.workspaceId, {
        requestId: 'bypass-everyone',
        content: 'Please both answer',
        everyone: true,
      })
      expect(all.turns.map((turn) => turn.agentId)).toEqual([first, second])
      expect(calls).toBe(1)
      await waitForTurn(workspace.workspaceId, all.turns[0]?.turnId ?? '', 'completed')
      expect(calls).toBeGreaterThanOrEqual(2)
      expect(bodies.every((body) => !body.includes('routing selector'))).toBe(true)
    } finally {
      await exports.default.stopWorkspace(workspace.workspaceId, {})
      vi.restoreAllMocks()
    }
  })

  it('answers a greeting in a one-member room and an affirmation of an agent question', async () => {
    const first = await newAgentId()
    const second = await newAgentId()
    let answer = `${'Long plan. '.repeat(1_700)}Shall I continue?`
    const delayed = Promise.withResolvers<void>()
    const bodies: string[] = []
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (_input, init) => {
      const body = requestBody(init)
      if (!isMemoryAgentRequest(body)) {
        bodies.push(body)
        if (body.includes('Draft it again')) await delayed.promise
      }
      return textResponse(answer)
    })
    const solo = await exports.default.createWorkspace({
      requestId: 'short-solo-create',
      name: 'Solo Room',
      memberIds: [first],
    })
    const pair = await exports.default.createWorkspace({
      requestId: 'short-pair-create',
      name: 'Pair Room',
      memberIds: [first, second],
    })
    const send = (workspaceId: string, requestId: string, content: string, mentions?: string[]) =>
      exports.default.sendWorkspaceMessage(workspaceId, {
        requestId,
        content,
        ...(mentions === undefined ? {} : { mentions }),
      })
    try {
      const greeting = await send(solo.workspaceId, 'short-greeting', 'こんにちは')
      expect(greeting.turns.map((turn) => turn.agentId)).toEqual([first])
      const thanks = await send(solo.workspaceId, 'short-thanks', 'ありがとう')
      expect(thanks.turns).toEqual([])

      const early = await send(pair.workspaceId, 'short-early-yes', 'はい')
      expect(early.turns).toEqual([])
      const asked = await send(pair.workspaceId, 'short-ask', 'Draft the plan', [second])
      await waitForTurn(pair.workspaceId, asked.turns[0]?.turnId ?? '', 'completed')
      const elsewhere = await exports.default.sendWorkspaceMessage(pair.workspaceId, {
        requestId: 'short-yes-elsewhere',
        content: 'はい',
        replyToMessageId: early.message.messageId,
      })
      expect(elsewhere.turns).toEqual([])
      const again = await send(pair.workspaceId, 'short-ask-again', 'Draft it again', [second])
      try {
        await waitForTurn(pair.workspaceId, again.turns[0]?.turnId ?? '', 'running')
        const interim = await send(pair.workspaceId, 'short-interim', 'Thanks')
        expect(interim.turns).toEqual([])
      } finally {
        delayed.resolve()
      }
      await waitForTurn(pair.workspaceId, again.turns[0]?.turnId ?? '', 'completed')
      answer = 'The plan is ready.'
      const yes = await send(pair.workspaceId, 'short-yes', 'はい')
      expect(yes.turns.map((turn) => turn.agentId)).toEqual([second])
      expect(yes.message.replyToMessageId).toBeUndefined()
      await waitForTurn(pair.workspaceId, yes.turns[0]?.turnId ?? '', 'completed')
      expect(bodies.at(-1)?.split('Shall I continue?')).toHaveLength(2)
      expect(bodies.at(-1)?.split('Long plan. ').length).toBeLessThan(500)
      const ok = await send(pair.workspaceId, 'short-ok', 'OK')
      expect(ok.turns).toEqual([])
    } finally {
      await exports.default.stopWorkspace(solo.workspaceId, {})
      await exports.default.stopWorkspace(pair.workspaceId, {})
      vi.restoreAllMocks()
    }
  })

  it('has every member answer when the selector finds that the owner asked all of them', async () => {
    const [first, second, third] = [await newAgentId(), await newAgentId(), await newAgentId()]
    let calls = 0
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (_input, init) => {
      const body = requestBody(init)
      if (isMemoryAgentRequest(body) || !body.includes('Everyone, remember it.'))
        return textResponse('')
      calls += 1
      return textResponse(
        calls === 1
          ? JSON.stringify({ primaryAgentId: second, optionalAgentId: null, everyone: true })
          : 'Noted',
      )
    })
    const workspace = await exports.default.createWorkspace({
      requestId: 'all-create',
      name: 'All Room',
      memberIds: [first, second, third],
    })
    try {
      await exports.default.sendWorkspaceMessage(workspace.workspaceId, {
        requestId: 'all-send',
        content: 'The fee is 500 yen. Everyone, remember it.',
      })
      await expect
        .poll(
          async () =>
            (await exports.default.workspaceTimeline(workspace.workspaceId)).turns.map((turn) => [
              turn.slot,
              turn.agentId,
              turn.state,
            ]),
          { timeout: 10_000 },
        )
        .toEqual([
          [0, second, 'completed'],
          [1, first, 'completed'],
          [2, third, 'completed'],
        ])
      expect(calls).toBe(4)
    } finally {
      vi.restoreAllMocks()
    }
  })

  it('reserves a selector route before calling the model so replayed sends do not double bill', async () => {
    const first = await newAgentId()
    const second = await newAgentId()
    const selector = Promise.withResolvers<Response>()
    let calls = 0
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (_input, init) => {
      const requestText = requestBody(init)
      if (isMemoryAgentRequest(requestText)) return textResponse('')
      calls += 1
      if (calls === 1) return await selector.promise
      return textResponse('Primary answer')
    })
    const workspace = await exports.default.createWorkspace({
      requestId: 'reserve-create',
      name: 'Reserve Room',
      memberIds: [first, second],
    })
    try {
      const request = {
        requestId: 'reserve-send',
        content: 'Please investigate the reservation behavior.',
      }
      const [left, right] = await Promise.all([
        exports.default.sendWorkspaceMessage(workspace.workspaceId, request),
        exports.default.sendWorkspaceMessage(workspace.workspaceId, request),
      ])
      expect(left.message.messageId).toBe(right.message.messageId)
      expect(left.needsMemberSelection).toBe(false)
      expect(right.needsMemberSelection).toBe(false)
      await expect.poll(() => calls, { timeout: 10_000 }).toBe(1)
      selector.resolve(
        textResponse(JSON.stringify({ primaryAgentId: first, optionalAgentId: null })),
      )
      await expect
        .poll(
          async () => (await exports.default.workspaceTimeline(workspace.workspaceId)).turns.length,
          { timeout: 10_000 },
        )
        .toBe(1)
      const timeline = await exports.default.workspaceTimeline(workspace.workspaceId)
      const turn = timeline.turns[0]
      if (turn === undefined) throw new Error('Missing turn')
      await waitForTurn(workspace.workspaceId, turn.turnId, 'completed')
      expect(calls).toBe(2)
      const usage = await runInDurableObject(env.AGENTS.getByName(first), async (_, state) =>
        listAllUsage((await openLocalDb(state.storage)).sql),
      )
      expect(usage.filter((row) => row.actorKind === 'system')).toHaveLength(1)
    } finally {
      await exports.default.stopWorkspace(workspace.workspaceId, {})
      vi.restoreAllMocks()
    }
  })

  it('cancels an uncommitted optional supplement when a new operator post arrives', async () => {
    const first = await newAgentId()
    const second = await newAgentId()
    const third = await newAgentId()
    let calls = 0
    const optionalHeld = Promise.withResolvers<string>()
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (_input, init) => {
      const requestText = requestBody(init)
      if (isMemoryAgentRequest(requestText)) return textResponse('')
      calls += 1
      if (calls === 1) {
        return textResponse(JSON.stringify({ primaryAgentId: first, optionalAgentId: second }))
      }
      if (calls === 2) return textResponse('Primary answer')
      if (calls === 3) return textResponse(await optionalHeld.promise)
      return textResponse('New answer')
    })
    const workspace = await exports.default.createWorkspace({
      requestId: 'cancel-optional-create',
      name: 'Cancel Optional Room',
      memberIds: [first, second, third],
    })
    try {
      await exports.default.sendWorkspaceMessage(workspace.workspaceId, {
        requestId: 'cancel-optional-send',
        content: 'Please investigate the original question.',
      })
      await expect
        .poll(
          async () => (await exports.default.workspaceTimeline(workspace.workspaceId)).turns.length,
          { timeout: 10_000 },
        )
        .toBe(2)
      const planned = await exports.default.workspaceTimeline(workspace.workspaceId)
      const primary = planned.turns.find((turn) => turn.slot === 0)
      const optional = planned.turns.find((turn) => turn.slot === 1)
      if (primary === undefined || optional === undefined) throw new Error('Missing turns')
      await waitForTurn(workspace.workspaceId, primary.turnId, 'completed')
      await waitForTurn(workspace.workspaceId, optional.turnId, 'running')
      await expect.poll(() => calls).toBe(3)
      const next = await exports.default.sendWorkspaceMessage(workspace.workspaceId, {
        requestId: 'cancel-optional-next',
        content: 'Actually answer this new question.',
        mentions: [third],
      })
      expect(next.cancelledTurns?.map((turn) => turn.turnId)).toEqual([optional.turnId])
      const nextTurn = next.turns[0]
      if (nextTurn === undefined) throw new Error('Missing next turn')
      await expect
        .poll(
          async () =>
            (await exports.default.workspaceTimeline(workspace.workspaceId)).turns.find(
              (turn) => turn.turnId === optional.turnId,
            )?.state,
          { timeout: 10_000 },
        )
        .toBe('cancelled')
      optionalHeld.resolve('Late optional answer')
      await waitForTurn(workspace.workspaceId, nextTurn.turnId, 'completed')
      const timeline = await exports.default.workspaceTimeline(workspace.workspaceId)
      expect(timeline.turns.find((turn) => turn.turnId === optional.turnId)).toMatchObject({
        state: 'cancelled',
      })
      expect(
        timeline.messages.filter(
          (message) => message.actor.kind === 'agent' && message.actor.agentId === second,
        ),
      ).toHaveLength(0)
      expect(
        timeline.messages
          .filter((message) => message.actor.kind === 'agent')
          .map((message) => message.content),
      ).toEqual(['Primary answer', 'New answer'])
      expect(calls).toBe(4)
    } finally {
      optionalHeld.resolve('Late optional answer')
      await exports.default.stopWorkspace(workspace.workspaceId, {})
      vi.restoreAllMocks()
    }
  })

  it('replays silent acknowledgements and rejects empty-eligible messages without storing them', async () => {
    const { first, second, workspace } = await setup('pair')
    const ackRequest = { requestId: 'silent-ack', content: 'ありがとう' }
    const ack = await exports.default.sendWorkspaceMessage(workspace.workspaceId, ackRequest)
    expect(ack.needsMemberSelection).toBe(false)
    const ackReplay = await exports.default.sendWorkspaceMessage(workspace.workspaceId, ackRequest)
    expect(ackReplay.needsMemberSelection).toBe(false)
    expect(ackReplay.message.messageId).toBe(ack.message.messageId)
    await exports.default.setWorkspaceMemberParticipation(workspace.workspaceId, {
      requestId: 'silent-first',
      agentId: first,
      participation: 'mentioned',
    })
    await exports.default.setWorkspaceMemberParticipation(workspace.workspaceId, {
      requestId: 'silent-second',
      agentId: second,
      participation: 'mentioned',
    })
    const pickerRequest = { requestId: 'silent-picker', content: 'Please answer this question.' }
    await expect(
      rejection(exports.default.sendWorkspaceMessage(workspace.workspaceId, pickerRequest)),
    ).resolves.toMatch(/workspace_member_selection_required/)
    const afterRejection = await exports.default.workspaceTimeline(workspace.workspaceId)
    expect(afterRejection.messages.map((message) => message.requestId)).toEqual(['silent-ack'])
    await exports.default.setWorkspaceMemberParticipation(workspace.workspaceId, {
      requestId: 'silent-first-restore',
      agentId: first,
      participation: 'normal',
    })
    const retried = await exports.default.sendWorkspaceMessage(workspace.workspaceId, pickerRequest)
    expect(retried.needsMemberSelection).toBe(false)
    expect(retried.turns.map((turn) => turn.agentId)).toEqual([first])
    const retriedReplay = await exports.default.sendWorkspaceMessage(
      workspace.workspaceId,
      pickerRequest,
    )
    expect(retriedReplay.message.messageId).toBe(retried.message.messageId)
  })

  it('rejects sends with no available members before storing or replaying them', async () => {
    const { first, second, workspace } = await setup('pair')
    await updateAgentStatus(management, { agentId: first, status: 'paused' })
    await updateAgentStatus(management, { agentId: second, status: 'paused' })
    const everyoneRequest = {
      requestId: 'none-everyone',
      content: 'Update everyone',
      everyone: true,
    }
    await expect(
      rejection(exports.default.sendWorkspaceMessage(workspace.workspaceId, everyoneRequest)),
    ).resolves.toMatch(/workspace_no_available_members/)
    const ordinaryRequest = { requestId: 'none-ordinary', content: 'Please answer' }
    await expect(
      rejection(exports.default.sendWorkspaceMessage(workspace.workspaceId, ordinaryRequest)),
    ).resolves.toMatch(/workspace_no_available_members/)
    const ackRequest = { requestId: 'none-ack', content: 'ありがとう' }
    await expect(
      rejection(exports.default.sendWorkspaceMessage(workspace.workspaceId, ackRequest)),
    ).resolves.toMatch(/workspace_no_available_members/)
    const timeline = await exports.default.workspaceTimeline(workspace.workspaceId)
    expect(timeline.messages).toEqual([])
    await updateAgentStatus(management, { agentId: first, status: 'active' })
    const retried = await exports.default.sendWorkspaceMessage(
      workspace.workspaceId,
      everyoneRequest,
    )
    expect(retried.needsMemberSelection).toBe(false)
    expect(retried.turns.map((turn) => turn.agentId)).toEqual([first])
  })

  it('waits for a slow choice of who answers', async () => {
    const first = await newAgentId()
    const second = await newAgentId()
    let calls = 0
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (_input, init) => {
      if (isMemoryAgentRequest(requestBody(init))) return textResponse('')
      calls += 1
      if (calls > 1) return textResponse('Chosen answer')
      await new Promise((resolve) => setTimeout(resolve, 2_500))
      return textResponse(JSON.stringify({ primaryAgentId: second, optionalAgentId: null }))
    })
    const workspace = await exports.default.createWorkspace({
      requestId: 'slow-choice-create',
      name: 'Slow Choice Room',
      memberIds: [first, second],
    })
    await exports.default.sendWorkspaceMessage(workspace.workspaceId, {
      requestId: 'slow-choice-send',
      content: 'Who should take this?',
    })
    await expect
      .poll(
        async () =>
          (await exports.default.workspaceTimeline(workspace.workspaceId)).messages.at(-1)?.actor,
        { timeout: 10_000 },
      )
      .toMatchObject({ kind: 'agent', agentId: second })
  })

  it('suppresses the optional contributor when the primary fails', async () => {
    const first = await newAgentId()
    const second = await newAgentId()
    const third = await newAgentId()
    let calls = 0
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (_input, init) => {
      const requestText = requestBody(init)
      if (isMemoryAgentRequest(requestText)) return textResponse('')
      calls += 1
      if (calls === 1) {
        return textResponse(JSON.stringify({ primaryAgentId: first, optionalAgentId: second }))
      }
      if (calls === 2) return new Response('fail', { status: 400 })
      return textResponse('Optional should not run')
    })
    const workspace = await exports.default.createWorkspace({
      requestId: 'primary-fail-create',
      name: 'Primary Fail Room',
      memberIds: [first, second, third],
    })
    try {
      await exports.default.sendWorkspaceMessage(workspace.workspaceId, {
        requestId: 'primary-fail-send',
        content: 'Please investigate this carefully.',
      })
      await expect
        .poll(
          async () => (await exports.default.workspaceTimeline(workspace.workspaceId)).turns.length,
          { timeout: 10_000 },
        )
        .toBe(2)
      const planned = await exports.default.workspaceTimeline(workspace.workspaceId)
      const primary = planned.turns.find((turn) => turn.slot === 0)
      const optional = planned.turns.find((turn) => turn.slot === 1)
      if (primary === undefined || optional === undefined) throw new Error('Missing turns')
      await waitForTurn(workspace.workspaceId, primary.turnId, 'failed')
      await waitForTurn(workspace.workspaceId, optional.turnId, 'cancelled')
      expect(calls).toBe(2)
      const timeline = await exports.default.workspaceTimeline(workspace.workspaceId)
      expect(timeline.messages.filter((message) => message.actor.kind === 'agent')).toHaveLength(0)
    } finally {
      await exports.default.stopWorkspace(workspace.workspaceId, {})
      vi.restoreAllMocks()
    }
  })

  it('re-evaluates pending turns when a member becomes mentioned-only', async () => {
    const first = await newAgentId()
    const second = await newAgentId()
    const third = await newAgentId()
    const held = Promise.withResolvers<string>()
    let calls = 0
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (_input, init) => {
      const requestText = requestBody(init)
      if (isMemoryAgentRequest(requestText)) return textResponse('')
      calls += 1
      if (calls === 1) {
        return textResponse(JSON.stringify({ primaryAgentId: first, optionalAgentId: second }))
      }
      if (calls === 2) return textResponse(await held.promise)
      return textResponse('Optional should not run')
    })
    const workspace = await exports.default.createWorkspace({
      requestId: 'mentioned-pending-create',
      name: 'Mentioned Pending Room',
      memberIds: [first, second, third],
    })
    try {
      await exports.default.sendWorkspaceMessage(workspace.workspaceId, {
        requestId: 'mentioned-pending-send',
        content: 'Please investigate this carefully.',
      })
      await expect
        .poll(
          async () => (await exports.default.workspaceTimeline(workspace.workspaceId)).turns.length,
          { timeout: 10_000 },
        )
        .toBe(2)
      const planned = await exports.default.workspaceTimeline(workspace.workspaceId)
      const primary = planned.turns.find((turn) => turn.slot === 0)
      const optional = planned.turns.find((turn) => turn.slot === 1)
      if (primary === undefined || optional === undefined) throw new Error('Missing turns')
      await expect.poll(() => calls, { timeout: 10_000 }).toBe(2)
      await exports.default.setWorkspaceMemberParticipation(workspace.workspaceId, {
        requestId: 'mentioned-pending-update',
        agentId: second,
        participation: 'mentioned',
      })
      held.resolve('Primary answer')
      await waitForTurn(workspace.workspaceId, primary.turnId, 'completed')
      await waitForTurn(workspace.workspaceId, optional.turnId, 'cancelled')
      expect(calls).toBe(2)
      const timeline = await exports.default.workspaceTimeline(workspace.workspaceId)
      expect(timeline.messages.filter((message) => message.actor.kind === 'agent')).toMatchObject([
        { actor: { agentId: first }, content: 'Primary answer' },
      ])
    } finally {
      held.resolve('Late')
      await exports.default.stopWorkspace(workspace.workspaceId, {})
      vi.restoreAllMocks()
    }
  })

  it('cancels a tool-using reply when its member becomes mentioned-only', async () => {
    const agentId = await newAgentId()
    const held = Promise.withResolvers<void>()
    let calls = 0
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (_input, init) => {
      if (isMemoryAgentRequest(requestBody(init))) return textResponse('')
      calls += 1
      if (calls > 1) return textResponse('Late answer')
      await held.promise
      return toolCallResponse({ name: 'memory_search', arguments: { query: 'plan' } })
    })
    const workspace = await exports.default.createWorkspace({
      requestId: 'mentioned-tool-create',
      name: 'Mentioned Tool Room',
      memberIds: [agentId],
    })
    try {
      const sent = await exports.default.sendWorkspaceMessage(workspace.workspaceId, {
        requestId: 'mentioned-tool-send',
        content: 'Please investigate this carefully.',
      })
      await expect.poll(() => calls, { timeout: 10_000 }).toBe(1)
      await exports.default.setWorkspaceMemberParticipation(workspace.workspaceId, {
        requestId: 'mentioned-tool-update',
        agentId,
        participation: 'mentioned',
      })
      held.resolve()
      await waitForTurn(workspace.workspaceId, sent.turns[0]?.turnId ?? '', 'cancelled')
      expect(calls).toBe(1)
    } finally {
      held.resolve()
      await exports.default.stopWorkspace(workspace.workspaceId, {})
      vi.restoreAllMocks()
    }
  })

  it('exposes and cancels a pending selector route through history and stop-all', async () => {
    const { first, workspace } = await setup('pair')
    const held = Promise.withResolvers<string>()
    const selectorSpy = vi.spyOn(AgentObject.prototype, 'workspaceRoute')
    let calls = 0
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (_input, init) => {
      const requestText = requestBody(init)
      if (isMemoryAgentRequest(requestText)) return textResponse('')
      calls += 1
      return textResponse(await held.promise)
    })
    try {
      const sent = await exports.default.sendWorkspaceMessage(workspace.workspaceId, {
        requestId: 'pending-route-send',
        content: 'Please investigate this carefully.',
      })
      expect(sent.routing).toBe(true)
      expect(sent.turns).toEqual([])
      await expect.poll(() => calls, { timeout: 10_000 }).toBe(1)
      const pending = await exports.default.workspaceTimeline(workspace.workspaceId)
      expect(pending.routingMessageIds).toEqual([sent.message.messageId])
      const stopped = await exports.default.stopWorkspace(workspace.workspaceId, {})
      expect(stopped.cancelledRouteMessageIds).toEqual([sent.message.messageId])
      await expect.poll(() => selectorSpy.mock.results.length, { timeout: 10_000 }).toBe(1)
      const selectorResult = selectorSpy.mock.results[0]
      held.resolve(JSON.stringify({ primaryAgentId: first, optionalAgentId: null }))
      if (selectorResult?.type === 'return' && selectorResult.value instanceof Promise) {
        await selectorResult.value.catch(() => undefined)
      }
      await expect
        .poll(
          async () =>
            (await exports.default.workspaceTimeline(workspace.workspaceId)).routingMessageIds,
          { timeout: 10_000 },
        )
        .toEqual([])
      const timeline = await exports.default.workspaceTimeline(workspace.workspaceId)
      expect(timeline.turns).toHaveLength(0)
      expect(timeline.messages.filter((message) => message.actor.kind === 'agent')).toHaveLength(0)
      expect(calls).toBe(1)
    } finally {
      held.resolve('Late')
      await exports.default.stopWorkspace(workspace.workspaceId, {})
      vi.restoreAllMocks()
    }
  })

  it('cancels a selecting route when the workspace is archived', async () => {
    const { second, workspace } = await setup('pair')
    const held = Promise.withResolvers<string>()
    let calls = 0
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (_input, init) => {
      const requestText = requestBody(init)
      if (isMemoryAgentRequest(requestText)) return textResponse('')
      calls += 1
      return textResponse(await held.promise)
    })
    try {
      const sent = await exports.default.sendWorkspaceMessage(workspace.workspaceId, {
        requestId: 'archive-selector-send',
        content: 'Please investigate this carefully.',
      })
      await expect.poll(() => calls, { timeout: 10_000 }).toBe(1)
      await exports.default.archiveWorkspace(workspace.workspaceId, {
        requestId: 'archive-selector-archive',
      })
      held.resolve(JSON.stringify({ primaryAgentId: second, optionalAgentId: null }))
      await expect
        .poll(
          async () =>
            runInDurableObject(
              env.AGENTS.getByName(workspaceObjectName(workspace.workspaceId)),
              async (_, state) => {
                const db = await openLocalDb(state.storage)
                return workspaceRoute(db, sent.message.messageId)?.state
              },
            ),
          { timeout: 10_000 },
        )
        .toBe('cancelled')
      expect(calls).toBe(1)
      const timeline = await exports.default.workspaceTimeline(workspace.workspaceId)
      expect(timeline.turns).toHaveLength(0)
      expect(timeline.messages.filter((message) => message.actor.kind === 'agent')).toHaveLength(0)
    } finally {
      held.resolve('Late')
      await exports.default.stopWorkspace(workspace.workspaceId, {})
      vi.restoreAllMocks()
    }
  })

  it('recovers a planning route after eviction without calling the selector again', async () => {
    const first = await newAgentId()
    const second = await newAgentId()
    const held = Promise.withResolvers<string>()
    let calls = 0
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (_input, init) => {
      const requestText = requestBody(init)
      if (isMemoryAgentRequest(requestText)) return textResponse('')
      calls += 1
      if (calls === 1) return textResponse(await held.promise)
      return textResponse('Recovered answer')
    })
    const workspace = await exports.default.createWorkspace({
      requestId: 'selector-evict-create',
      name: 'Selector Evict Room',
      memberIds: [first, second],
    })
    try {
      await exports.default.sendWorkspaceMessage(workspace.workspaceId, {
        requestId: 'selector-evict-send',
        content: 'Please investigate this carefully.',
      })
      await expect.poll(() => calls, { timeout: 10_000 }).toBe(1)
      await evictDurableObject(env.AGENTS.getByName(workspaceObjectName(workspace.workspaceId)))
      held.resolve(JSON.stringify({ primaryAgentId: second, optionalAgentId: null }))
      await expect
        .poll(
          async () => (await exports.default.workspaceTimeline(workspace.workspaceId)).turns.length,
          { timeout: 10_000 },
        )
        .toBe(1)
      const planned = await exports.default.workspaceTimeline(workspace.workspaceId)
      const turn = planned.turns[0]
      if (turn === undefined) throw new Error('Missing turn')
      expect(turn.agentId).toBe(first)
      await waitForTurn(workspace.workspaceId, turn.turnId, 'completed')
      expect(calls).toBe(2)
      const timeline = await exports.default.workspaceTimeline(workspace.workspaceId)
      expect(timeline.messages.filter((message) => message.actor.kind === 'agent')).toMatchObject([
        { actor: { agentId: first }, content: 'Recovered answer' },
      ])
    } finally {
      held.resolve('Late')
      await exports.default.stopWorkspace(workspace.workspaceId, {})
      vi.restoreAllMocks()
    }
  })

  it('cancels a pending optional turn when its member is removed and rejoined', async () => {
    const first = await newAgentId()
    const second = await newAgentId()
    const third = await newAgentId()
    const held = Promise.withResolvers<string>()
    let calls = 0
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (_input, init) => {
      const requestText = requestBody(init)
      if (isMemoryAgentRequest(requestText)) return textResponse('')
      calls += 1
      if (calls === 1) {
        return textResponse(JSON.stringify({ primaryAgentId: first, optionalAgentId: second }))
      }
      if (calls === 2) return textResponse(await held.promise)
      return textResponse('Optional should not run')
    })
    const workspace = await exports.default.createWorkspace({
      requestId: 'rejoin-pending-create',
      name: 'Rejoin Pending Room',
      memberIds: [first, second, third],
    })
    try {
      await exports.default.sendWorkspaceMessage(workspace.workspaceId, {
        requestId: 'rejoin-pending-send',
        content: 'Please investigate this carefully.',
      })
      await expect
        .poll(
          async () => (await exports.default.workspaceTimeline(workspace.workspaceId)).turns.length,
          { timeout: 10_000 },
        )
        .toBe(2)
      const planned = await exports.default.workspaceTimeline(workspace.workspaceId)
      const primary = planned.turns.find((turn) => turn.slot === 0)
      const optional = planned.turns.find((turn) => turn.slot === 1)
      if (primary === undefined || optional === undefined) throw new Error('Missing turns')
      await expect.poll(() => calls, { timeout: 10_000 }).toBe(2)
      await exports.default.changeWorkspaceMembers(workspace.workspaceId, {
        requestId: 'rejoin-pending-remove',
        memberIds: [first, third],
      })
      await exports.default.changeWorkspaceMembers(workspace.workspaceId, {
        requestId: 'rejoin-pending-add',
        memberIds: [first, second, third],
      })
      held.resolve('Primary answer')
      await waitForTurn(workspace.workspaceId, primary.turnId, 'completed')
      await waitForTurn(workspace.workspaceId, optional.turnId, 'cancelled')
      expect(calls).toBe(2)
      const timeline = await exports.default.workspaceTimeline(workspace.workspaceId)
      expect(timeline.messages.filter((message) => message.actor.kind === 'agent')).toMatchObject([
        { actor: { agentId: first }, content: 'Primary answer' },
      ])
    } finally {
      held.resolve('Late')
      await exports.default.stopWorkspace(workspace.workspaceId, {})
      vi.restoreAllMocks()
    }
  })

  it('batches member settings for routing candidates in one lookup', async () => {
    const first = await newAgentId()
    const second = await newAgentId()
    const third = await newAgentId()
    await updateSettings(first, { description: 'First specialist' })
    await updateSettings(second, { description: 'Second specialist' })
    const settings = await currentSettingsByAgentIds(management, [first, second, third])
    expect(settings.get(first)).toContain('First specialist')
    expect(settings.get(second)).toContain('Second specialist')
    expect(settings.size).toBe(3)
    expect(await currentSettingsByAgentIds(management, [])).toEqual(new Map())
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
    expect(await rejection(exports.default.subscribeWorkspace(unknown))).toMatch(
      /Unknown workspace/,
    )
    expect(await hasStorage(name)).toBe(false)
  })

  it('publishes concurrent send and retry replays only once', async () => {
    const { first, workspace } = await setup('pair')
    const held = Promise.withResolvers<void>()
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => {
      await held.promise
      return textResponse('Done')
    })
    const detail = streamReader(
      await exports.default.subscribeWorkspace(workspace.workspaceId, { detail: true }),
    )
    const frames: WorkspaceStreamEvent[] = []
    const pump = (async () => {
      try {
        for (;;) frames.push(await detail.next())
      } catch {
        return
      }
    })()
    const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))
    try {
      await expect.poll(() => frames.length).toBeGreaterThan(0)
      const request = { requestId: 'frame-send', content: 'Frame once', mentions: [first] }
      const [left, right] = await Promise.all([
        exports.default.sendWorkspaceMessage(workspace.workspaceId, request),
        exports.default.sendWorkspaceMessage(workspace.workspaceId, request),
      ])
      expect(left.message.messageId).toBe(right.message.messageId)
      await pause(250)
      expect(frames.filter((frame) => frame.type === 'message')).toHaveLength(1)
      const turn = left.turns[0]
      if (turn === undefined) throw new Error('Missing turn')
      expect(
        frames.filter(
          (frame) =>
            frame.type === 'turn' &&
            frame.turn.turnId === turn.turnId &&
            frame.turn.state === 'pending',
        ),
      ).toHaveLength(1)
      await exports.default.stopWorkspace(workspace.workspaceId, { turnId: turn.turnId })
      await pause(150)
      const beforeRetry = frames.length
      const retryRequest = { requestId: 'frame-retry', turnId: turn.turnId }
      const [retryLeft, retryRight] = await Promise.all([
        exports.default.retryWorkspaceTurn(workspace.workspaceId, retryRequest),
        exports.default.retryWorkspaceTurn(workspace.workspaceId, retryRequest),
      ])
      expect(retryLeft.turn.turnId).toBe(retryRight.turn.turnId)
      held.resolve()
      await waitForTurn(workspace.workspaceId, retryLeft.turn.turnId, 'completed')
      await expect
        .poll(() =>
          frames
            .slice(beforeRetry)
            .some(
              (frame) =>
                frame.type === 'turn' &&
                frame.turn.turnId === retryLeft.turn.turnId &&
                frame.turn.state === 'completed',
            ),
        )
        .toBe(true)
      const retryFrames = frames.slice(beforeRetry)
      expect(
        retryFrames.filter(
          (frame) =>
            frame.type === 'turn' &&
            frame.turn.turnId === retryLeft.turn.turnId &&
            frame.turn.state === 'pending',
        ),
      ).toHaveLength(1)
    } finally {
      held.resolve()
      await detail.close()
      await pump
      vi.restoreAllMocks()
    }
  })
})

it('continues a route when a departed candidate leaves another valid candidate', async () => {
  const first = await newAgentId()
  const second = await newAgentId()
  let calls = 0
  const selector = Promise.withResolvers<Response>()
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (_input, init) => {
    const requestText = requestBody(init)
    if (isMemoryAgentRequest(requestText) || !requestText.includes('Who should answer this?'))
      return textResponse('')
    calls += 1
    if (calls === 1) return await selector.promise
    return textResponse('Remaining answer')
  })
  const workspace = await exports.default.createWorkspace({
    requestId: 'route-depart-create',
    name: 'Route Depart Room',
    memberIds: [first, second],
  })
  try {
    await exports.default.sendWorkspaceMessage(workspace.workspaceId, {
      requestId: 'route-depart-send',
      content: 'Who should answer this?',
    })
    await expect.poll(() => calls, { timeout: 10_000 }).toBe(1)
    await exports.default.changeWorkspaceMembers(workspace.workspaceId, {
      requestId: 'route-depart-members',
      memberIds: [second],
    })
    selector.resolve(textResponse(JSON.stringify({ primaryAgentId: first })))
    await expect
      .poll(
        async () => (await exports.default.workspaceTimeline(workspace.workspaceId)).turns.length,
        { timeout: 10_000 },
      )
      .toBe(1)
    const timeline = await exports.default.workspaceTimeline(workspace.workspaceId)
    const turn = timeline.turns[0]
    if (turn === undefined) throw new Error('Missing route turn')
    expect(turn.agentId).toBe(second)
    await waitForTurn(workspace.workspaceId, turn.turnId, 'completed')
    const done = await exports.default.workspaceTimeline(workspace.workspaceId)
    expect(done.messages.filter((message) => message.actor.kind === 'agent')).toMatchObject([
      { actor: { agentId: second }, content: 'Remaining answer' },
    ])
    expect(calls).toBe(2)
  } finally {
    await exports.default.stopWorkspace(workspace.workspaceId, {})
    vi.restoreAllMocks()
  }
})

describe('workspace memory curation', () => {
  it('curates a mentioned operator preference into the target member scope', async () => {
    const research = await newAgentId()
    const reviewer = await newAgentId()
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (_input, init) => {
      const body = requestBody(init)
      if (!isMemoryAgentRequest(body)) return textResponse('Noted.')
      const step = toolResults(body)
      if (step === 0) return toolCallResponse({ name: 'read_entries', arguments: {} })
      if (step === 1) {
        return toolCallResponse({
          name: 'memory_write',
          arguments: {
            kind: 'instruction',
            content: 'Write reports in Japanese from now on.',
            sourceEntryFrom: 1,
            scope: `agent:${research}`,
          },
        })
      }
      if (step === 2) {
        return toolCallResponse({ name: 'finish_extraction', arguments: { lastEntryId: 1 } })
      }
      return textResponse('Extracted.')
    })
    const workspace = await exports.default.createWorkspace({
      requestId: 'curation-create',
      name: 'Curation Room',
      instructions: 'Keep decisions concise.',
      memberIds: [research, reviewer],
    })
    try {
      const sent = await exports.default.sendWorkspaceMessage(workspace.workspaceId, {
        requestId: 'curation-send',
        content: 'Write reports in Japanese from now on.',
        mentions: [research],
      })
      const seq = sent.message.seq
      const allowed = env.AGENTS.getByName(workspaceObjectName(workspace.workspaceId))
      expect(
        await allowed.workspaceCurationAllowed({
          scope: `agent:${research}`,
          from: seq,
          to: seq,
        }),
      ).toBe(true)
      expect(
        await allowed.workspaceCurationAllowed({ scope: 'shared:global', from: seq, to: seq }),
      ).toBe(false)
      await env.AGENTS.getByName(MEMORY_AGENT_NAME).enqueue({
        kind: 'extract',
        sourceKind: 'workspace',
        sourceWorkspaceId: workspace.workspaceId,
        afterEntry: 0,
        throughEntry: seq,
      })
      await runInDurableObject(env.AGENTS.getByName(MEMORY_AGENT_NAME), (_instance, state) =>
        state.storage.put('kodama:alarm:jobs', Date.now() - 1),
      )
      await runDurableObjectAlarm(env.AGENTS.getByName(MEMORY_AGENT_NAME))
      await expect
        .poll(() => listActiveRecordContents(memoryDb(env.MEMORY_DB), `agent:${research}`), {
          timeout: 10_000,
        })
        .toContain('Write reports in Japanese from now on.')
      expect(
        await listActiveRecordContents(
          memoryDb(env.MEMORY_DB),
          `workspace:${workspace.workspaceId}`,
        ),
      ).toEqual([])
      const roomWide = await exports.default.sendWorkspaceMessage(workspace.workspaceId, {
        requestId: 'curation-room-wide-send',
        content: 'Everyone should write reports in Japanese from now on.',
        everyone: true,
      })
      const roomWideSeq = roomWide.message.seq
      expect(
        await allowed.workspaceCurationAllowed({
          scope: 'shared:global',
          from: roomWideSeq,
          to: roomWideSeq,
        }),
      ).toBe(false)
      const shared = await exports.default.sendWorkspaceMessage(workspace.workspaceId, {
        requestId: 'curation-shared-send',
        content: 'Save this to shared:global for everyone: write reports in Japanese from now on.',
        mentions: [research],
      })
      const sharedSeq = shared.message.seq
      expect(
        await allowed.workspaceCurationAllowed({
          scope: 'shared:global',
          from: sharedSeq,
          to: sharedSeq,
        }),
      ).toBe(false)
      await updateSettings(reviewer, { sharedSpaces: [] })
      expect(
        await allowed.workspaceCurationAllowed({
          scope: 'shared:global',
          from: sharedSeq,
          to: sharedSeq,
        }),
      ).toBe(false)
      await updateSettings(research, { memoryPolicy: { extract: false, remember: true } })
      expect(
        await allowed.workspaceCurationAllowed({
          scope: `agent:${research}`,
          from: seq,
          to: seq,
        }),
      ).toBe(false)
      expect(
        await allowed.workspaceCurationAllowed({
          scope: `workspace:${workspace.workspaceId}`,
          from: seq,
          to: seq,
        }),
      ).toBe(false)
    } finally {
      vi.restoreAllMocks()
    }
  })

  it('does not attribute a reply to its quoted author when another member is mentioned', async () => {
    const research = await newAgentId()
    const reviewer = await newAgentId()
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (_input, init) => {
      const body = requestBody(init)
      if (isMemoryAgentRequest(body)) return textResponse('Noted.')
      return textResponse('Research reply')
    })
    const workspace = await exports.default.createWorkspace({
      requestId: 'curation-audience-create',
      name: 'Audience Room',
      instructions: 'Keep decisions concise.',
      memberIds: [research, reviewer],
    })
    try {
      const first = await exports.default.sendWorkspaceMessage(workspace.workspaceId, {
        requestId: 'curation-audience-research',
        content: 'Research, share your current finding.',
        mentions: [research],
      })
      const firstTurn = first.turns[0]
      if (firstTurn === undefined) throw new Error('Missing research turn')
      await waitForTurn(workspace.workspaceId, firstTurn.turnId, 'completed')
      const timeline = await exports.default.workspaceTimeline(workspace.workspaceId, { limit: 50 })
      const researchReply = timeline.messages.find(
        (message) => message.actor.kind === 'agent' && message.actor.agentId === research,
      )
      if (researchReply === undefined) throw new Error('Missing research reply')
      const reply = await exports.default.sendWorkspaceMessage(workspace.workspaceId, {
        requestId: 'curation-audience-reply',
        content: 'Reviewer, please adopt this preference.',
        mentions: [reviewer],
        replyToMessageId: researchReply.messageId,
      })
      const seq = reply.message.seq
      const stub = env.AGENTS.getByName(workspaceObjectName(workspace.workspaceId))
      expect(
        await stub.workspaceCurationAllowed({ scope: `agent:${research}`, from: seq, to: seq }),
      ).toBe(false)
      expect(
        await stub.workspaceCurationAllowed({ scope: `agent:${reviewer}`, from: seq, to: seq }),
      ).toBe(true)
      const plainReply = await exports.default.sendWorkspaceMessage(workspace.workspaceId, {
        requestId: 'curation-audience-plain-reply',
        content: 'Continue the same point.',
        replyToMessageId: researchReply.messageId,
      })
      const plainSeq = plainReply.message.seq
      expect(
        await stub.workspaceCurationAllowed({
          scope: `agent:${research}`,
          from: plainSeq,
          to: plainSeq,
        }),
      ).toBe(true)
      const everyone = await exports.default.sendWorkspaceMessage(workspace.workspaceId, {
        requestId: 'curation-audience-everyone',
        content: 'Everyone please note this.',
        everyone: true,
      })
      const everyoneSeq = everyone.message.seq
      expect(
        await stub.workspaceCurationAllowed({
          scope: `agent:${research}`,
          from: everyoneSeq,
          to: everyoneSeq,
        }),
      ).toBe(false)
      const everyoneReply = await exports.default.sendWorkspaceMessage(workspace.workspaceId, {
        requestId: 'curation-audience-everyone-reply',
        content: 'Everyone, follow up on this point.',
        everyone: true,
        replyToMessageId: researchReply.messageId,
      })
      const everyoneReplySeq = everyoneReply.message.seq
      expect(
        await stub.workspaceCurationAllowed({
          scope: `agent:${research}`,
          from: everyoneReplySeq,
          to: everyoneReplySeq,
        }),
      ).toBe(false)
      expect(
        await stub.workspaceCurationAllowed({
          scope: `workspace:${workspace.workspaceId}`,
          from: everyoneReplySeq,
          to: everyoneReplySeq,
        }),
      ).toBe(true)
      const peer = timeline.messages.find(
        (message) => message.actor.kind === 'agent' && message.actor.agentId === research,
      )
      if (peer === undefined) throw new Error('Missing peer message')
      expect(
        await stub.workspaceCurationAllowed({
          scope: `agent:${research}`,
          from: peer.seq,
          to: peer.seq,
        }),
      ).toBe(false)
    } finally {
      await exports.default.stopWorkspace(workspace.workspaceId, {})
      vi.restoreAllMocks()
    }
  })

  it('auto dispatches extraction and applies the learned preference in another room and DM', async () => {
    const research = await newAgentId()
    const reviewer = await newAgentId()
    const bodies: string[] = []
    let memorySeq = 1
    let roomAId = ''
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (_input, init) => {
      const body = requestBody(init)
      if (!isMemoryAgentRequest(body)) {
        bodies.push(body)
        return textResponse('Agent answer')
      }
      if (!body.includes(`Job: extract, from workspace ${roomAId}`)) return textResponse('')
      const step = toolResults(body)
      if (step === 0) return toolCallResponse({ name: 'read_entries', arguments: {} })
      if (step === 1) {
        return toolCallResponse({
          name: 'memory_write',
          arguments: {
            kind: 'instruction',
            content: 'Use bullet points in reports.',
            sourceEntryFrom: memorySeq,
            sourceEntryTo: memorySeq,
            scope: `agent:${research}`,
          },
        })
      }
      if (step === 2) {
        return toolCallResponse({
          name: 'finish_extraction',
          arguments: { lastEntryId: memorySeq },
        })
      }
      return textResponse('Extracted.')
    })
    const roomA = await exports.default.createWorkspace({
      requestId: 'auto-curation-a',
      name: 'Room A',
      memberIds: [research, reviewer],
    })
    roomAId = roomA.workspaceId
    const roomB = await exports.default.createWorkspace({
      requestId: 'auto-curation-b',
      name: 'Room B',
      memberIds: [research],
    })
    try {
      const sent = await exports.default.sendWorkspaceMessage(roomA.workspaceId, {
        requestId: 'auto-curation-a-send',
        content: 'Use bullet points in reports from now on.',
        mentions: [research],
      })
      memorySeq = sent.message.seq
      const turn = sent.turns[0]
      if (turn === undefined) throw new Error('Missing turn')
      await waitForTurn(roomA.workspaceId, turn.turnId, 'completed')
      await runInDurableObject(
        env.AGENTS.getByName(workspaceObjectName(roomA.workspaceId)),
        async (instance, state) => {
          const local = await openLocalDb(state.storage)
          local.sql.exec(
            'UPDATE kodama_workspace_extraction SET flush_after = 0 WHERE workspace_id = ?',
            roomA.workspaceId,
          )
          await instance.alarm()
        },
      )
      await runInDurableObject(env.AGENTS.getByName(MEMORY_AGENT_NAME), (_instance, state) =>
        state.storage.put('kodama:alarm:jobs', Date.now() - 1),
      )
      await runDurableObjectAlarm(env.AGENTS.getByName(MEMORY_AGENT_NAME))
      await expect
        .poll(() => listActiveRecordContents(memoryDb(env.MEMORY_DB), `agent:${research}`), {
          timeout: 10_000,
        })
        .toContain('Use bullet points in reports.')
      const beforeB = bodies.length
      const roomBContent = 'Check the report format in Room B.'
      const sentB = await exports.default.sendWorkspaceMessage(roomB.workspaceId, {
        requestId: 'auto-curation-b-send',
        content: roomBContent,
        mentions: [research],
      })
      const turnB = sentB.turns[0]
      if (turnB === undefined) throw new Error('Missing turn')
      await waitForTurn(roomB.workspaceId, turnB.turnId, 'completed')
      const roomBPrompts = bodies.slice(beforeB).filter((body) => body.includes(roomBContent))
      expect(roomBPrompts.length).toBeGreaterThanOrEqual(1)
      const roomBText = roomBPrompts.join('\n')
      expect(roomBText).toContain('Use bullet points in reports.')
      expect(roomBText).not.toContain('Room A')
      expect(roomBText).not.toContain('Use bullet points in reports from now on.')

      const beforeResearchDm = bodies.length
      const researchDmContent = 'Summarize your reporting preference for research.'
      await exports.default.sendMessage(research, {
        requestId: 'auto-curation-research-dm',
        content: researchDmContent,
      })
      await waitForAnswer(research, 'auto-curation-research-dm')
      const researchPrompts = bodies
        .slice(beforeResearchDm)
        .filter((body) => body.includes(researchDmContent))
      expect(researchPrompts.length).toBeGreaterThanOrEqual(1)
      const researchDm = researchPrompts.join('\n')
      expect(researchDm).toContain('Use bullet points in reports.')
      expect(researchDm).not.toContain('Room A')
      expect(researchDm).not.toContain('Use bullet points in reports from now on.')

      const beforeReviewerDm = bodies.length
      const reviewerDmContent = 'Summarize your reporting preference for reviewer.'
      await exports.default.sendMessage(reviewer, {
        requestId: 'auto-curation-reviewer-dm',
        content: reviewerDmContent,
      })
      await waitForAnswer(reviewer, 'auto-curation-reviewer-dm')
      const reviewerPrompts = bodies
        .slice(beforeReviewerDm)
        .filter((body) => body.includes(reviewerDmContent))
      expect(reviewerPrompts.length).toBeGreaterThanOrEqual(1)
      const reviewerDm = reviewerPrompts.join('\n')
      expect(reviewerDm).not.toContain('Use bullet points in reports.')
      expect(reviewerDm).not.toContain('Room A')
      expect(reviewerDm).not.toContain('Use bullet points in reports from now on.')
    } finally {
      vi.restoreAllMocks()
    }
  })

  it('writes what a member already saved from the message only as a different claim', async () => {
    const member = await newAgentId()
    const db = memoryDb(env.MEMORY_DB)
    const workspace = await exports.default.createWorkspace({
      requestId: 'curation-remembered-create',
      name: 'Remembered Room',
      memberIds: [member],
    })
    let outputs: string[] = []
    const write = (content: string, distinctFrom?: string[]) =>
      toolCallResponse({
        name: 'memory_write',
        arguments: {
          kind: 'instruction',
          content,
          sourceEntryFrom: 1,
          scope: `agent:${member}`,
          ...(distinctFrom && { distinctFrom }),
        },
      })
    let savedId = ''
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (_input, init) => {
      const body = requestBody(init)
      if (!isMemoryAgentRequest(body)) return textResponse('Noted.')
      if (!body.includes(`Job: extract, from workspace ${workspace.workspaceId}`))
        return textResponse('')
      const step = toolResults(body)
      outputs = toolOutputs(body)
      if (step === 0) return toolCallResponse({ name: 'read_entries', arguments: {} })
      if (step === 1) return write('State the conclusion before anything else.')
      if (step === 2) return write('Cite a source for every number.', [savedId])
      if (step === 3)
        return toolCallResponse({ name: 'finish_extraction', arguments: { lastEntryId: 1 } })
      return textResponse('Extracted.')
    })
    try {
      const { message } = await exports.default.sendWorkspaceMessage(workspace.workspaceId, {
        requestId: 'curation-remembered-send',
        content: 'Remember: conclusion first, and cite a source for every number.',
        mentions: [member],
      })
      const now = Date.now()
      const saved = await applyOperation(
        db,
        { opId: uuidv7(), jobId: 'job', runId: 'run', actor: 'test', now },
        {
          type: 'write',
          record: {
            scope: `agent:${member}`,
            kind: 'instruction',
            content: 'Write the conclusion first.',
            origin: 'remember',
            sourceKind: 'workspace',
            sourceAgentId: workspace.workspaceId,
            sourceEntries: { from: message.seq, to: message.seq },
            observedAt: now,
          },
        },
      )
      if (saved.status !== 'applied') throw new Error('seed write failed')
      savedId = saved.recordId
      await env.AGENTS.getByName(MEMORY_AGENT_NAME).enqueue({
        kind: 'extract',
        sourceKind: 'workspace',
        sourceWorkspaceId: workspace.workspaceId,
        afterEntry: 0,
        throughEntry: message.seq,
      })
      await flushExtraction(workspace.workspaceId)
      await expect.poll(() => outputs.length, { timeout: 10_000 }).toBeGreaterThanOrEqual(3)
      expect(outputs[1]).toContain(`- id=${savedId}: Write the conclusion first.`)
      expect(outputs[2]).toContain('applied')
      expect(new Set(await listActiveRecordContents(db, `agent:${member}`))).toEqual(
        new Set(['Write the conclusion first.', 'Cite a source for every number.']),
      )
    } finally {
      vi.restoreAllMocks()
    }
  })

  it('supersedes an earlier room-derived member instruction without mixing DM records', async () => {
    const research = await newAgentId()
    const reviewer = await newAgentId()
    const workspace = await exports.default.createWorkspace({
      requestId: 'curation-destination-create',
      name: 'Destination Room',
      memberIds: [research, reviewer],
    })
    const now = Date.now()
    const oldWritten = await applyOperation(
      memoryDb(env.MEMORY_DB),
      { opId: uuidv7(), jobId: 'job', runId: 'run', actor: 'test', now },
      {
        type: 'write',
        record: {
          scope: `agent:${research}`,
          kind: 'instruction',
          content: 'Use table preference in reports.',
          origin: 'extraction',
          sourceKind: 'workspace',
          sourceAgentId: workspace.workspaceId,
          sourceEntries: { from: 1, to: 1 },
          observedAt: now,
        },
      },
    )
    const dmWritten = await applyOperation(
      memoryDb(env.MEMORY_DB),
      { opId: uuidv7(), jobId: 'job', runId: 'run', actor: 'test', now },
      {
        type: 'write',
        record: {
          scope: `agent:${research}`,
          kind: 'instruction',
          content: 'Use table preference in reports DM secret.',
          origin: 'remember',
          sourceKind: 'agent',
          sourceAgentId: research,
          sourceEntries: { from: 1, to: 1 },
          observedAt: now,
        },
      },
    )
    if (oldWritten.status !== 'applied' || dmWritten.status !== 'applied') {
      throw new Error('seed write failed')
    }
    const old = await findMemoryRecordById(memoryDb(env.MEMORY_DB), oldWritten.recordId)
    if (old === undefined) throw new Error('Missing old record')
    const toolSequence: string[] = []
    const outputs: string[] = []
    let secondSeq = 2
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (_input, init) => {
      const body = requestBody(init)
      if (!isMemoryAgentRequest(body)) return textResponse('Agent answer')
      if (!body.includes(`Job: extract, from workspace ${workspace.workspaceId}`)) {
        return textResponse('')
      }
      const step = toolResults(body)
      const track = body.includes('entries after 0')
      if (step === 0) {
        if (track) toolSequence.push('read_entries')
        return toolCallResponse({ name: 'read_entries', arguments: {} })
      }
      if (step === 1) {
        if (track) toolSequence.push('memory_search')
        return toolCallResponse({
          name: 'memory_search',
          arguments: { query: 'table preference' },
        })
      }
      if (step === 2) {
        if (track) toolSequence.push('memory_supersede')
        outputs.push(toolOutputs(body).join('\n'))
        return toolCallResponse({
          name: 'memory_supersede',
          arguments: {
            oldId: old.id,
            oldRevision: old.revision,
            kind: 'instruction',
            content: 'Use bullet points in reports.',
            sourceEntryFrom: secondSeq,
            sourceEntryTo: secondSeq,
            scope: `agent:${research}`,
          },
        })
      }
      if (step === 3) {
        if (track) toolSequence.push('finish_extraction')
        return toolCallResponse({
          name: 'finish_extraction',
          arguments: { lastEntryId: secondSeq },
        })
      }
      return textResponse('Extracted.')
    })
    try {
      await exports.default.sendWorkspaceMessage(workspace.workspaceId, {
        requestId: 'curation-destination-send-1',
        content: 'Use table preference in reports.',
        mentions: [research],
      })
      const second = await exports.default.sendWorkspaceMessage(workspace.workspaceId, {
        requestId: 'curation-destination-send-2',
        content: 'Use bullet points in reports instead.',
        mentions: [research],
      })
      secondSeq = second.message.seq
      await env.AGENTS.getByName(MEMORY_AGENT_NAME).enqueue({
        kind: 'extract',
        sourceKind: 'workspace',
        sourceWorkspaceId: workspace.workspaceId,
        afterEntry: 0,
        throughEntry: secondSeq,
      })
      await runInDurableObject(env.AGENTS.getByName(MEMORY_AGENT_NAME), (_instance, state) =>
        state.storage.put('kodama:alarm:jobs', Date.now() - 1),
      )
      await runDurableObjectAlarm(env.AGENTS.getByName(MEMORY_AGENT_NAME))
      await expect
        .poll(
          () =>
            sourceExtractionCheckpoint(memoryDb(env.MEMORY_DB), 'workspace', workspace.workspaceId),
          { timeout: 10_000 },
        )
        .toBe(secondSeq)
      await expect
        .poll(() => listActiveRecordContents(memoryDb(env.MEMORY_DB), `agent:${research}`), {
          timeout: 10_000,
        })
        .toContain('Use bullet points in reports.')
      expect(
        await listActiveRecordContents(memoryDb(env.MEMORY_DB), `agent:${research}`),
      ).not.toContain('Use table preference in reports.')
      expect(
        await listActiveRecordContents(memoryDb(env.MEMORY_DB), `agent:${research}`),
      ).toContain('Use table preference in reports DM secret.')
      const output = outputs.join('\n')
      expect(output).toContain(`id=${old.id}`)
      expect(output).toContain(`scope=agent:${research}`)
      expect(output).not.toContain(dmWritten.recordId)
      expect(output).not.toContain('DM secret')
      expect(toolSequence).toEqual([
        'read_entries',
        'memory_search',
        'memory_supersede',
        'finish_extraction',
      ])
    } finally {
      vi.restoreAllMocks()
    }
  })

  it('reprocesses the remaining suffix after an early checkpoint before later ranges', async () => {
    const member = await newAgentId()
    const workspace = await exports.default.createWorkspace({
      requestId: 'curation-early-create',
      name: 'Early Checkpoint Room',
      memberIds: [member],
    })
    const afterOrder: string[] = []
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (_input, init) => {
      const body = requestBody(init)
      if (!isMemoryAgentRequest(body)) return textResponse('Agent answer')
      if (!body.includes(`Job: extract, from workspace ${workspace.workspaceId}`)) {
        return textResponse('')
      }
      const after = /entries after (\d+)/.exec(body)?.[1]
      if (after === undefined) throw new Error('Missing afterEntry')
      if (!afterOrder.includes(after)) afterOrder.push(after)
      const step = toolResults(body)
      if (step === 0) return toolCallResponse({ name: 'read_entries', arguments: {} })
      if (step === 1) {
        return toolCallResponse({
          name: 'finish_extraction',
          arguments: { lastEntryId: Number(after) === 0 ? 1 : Number(after) + 1 },
        })
      }
      return textResponse('Extracted.')
    })
    try {
      for (const index of [1, 2, 3]) {
        await exports.default.sendWorkspaceMessage(workspace.workspaceId, {
          requestId: `curation-early-send-${index}`,
          content: `Note ${index}.`,
          mentions: [member],
        })
      }
      await env.AGENTS.getByName(MEMORY_AGENT_NAME).enqueue({
        kind: 'extract',
        sourceKind: 'workspace',
        sourceWorkspaceId: workspace.workspaceId,
        afterEntry: 0,
        throughEntry: 2,
      })
      await env.AGENTS.getByName(MEMORY_AGENT_NAME).enqueue({
        kind: 'extract',
        sourceKind: 'workspace',
        sourceWorkspaceId: workspace.workspaceId,
        afterEntry: 2,
        throughEntry: 3,
      })
      await runInDurableObject(env.AGENTS.getByName(MEMORY_AGENT_NAME), (_instance, state) =>
        state.storage.put('kodama:alarm:jobs', Date.now() - 1),
      )
      await runDurableObjectAlarm(env.AGENTS.getByName(MEMORY_AGENT_NAME))
      await expect
        .poll(
          () =>
            sourceExtractionCheckpoint(memoryDb(env.MEMORY_DB), 'workspace', workspace.workspaceId),
          { timeout: 10_000 },
        )
        .toBe(3)
      expect(afterOrder).toEqual(['0', '1', '2'])
    } finally {
      vi.restoreAllMocks()
    }
  })

  async function flushExtraction(workspaceId: string): Promise<void> {
    await runInDurableObject(
      env.AGENTS.getByName(workspaceObjectName(workspaceId)),
      async (instance, state) => {
        const local = await openLocalDb(state.storage)
        local.sql.exec('UPDATE kodama_workspace_extraction SET flush_after = 0')
        await instance.alarm()
      },
    )
    await runInDurableObject(env.AGENTS.getByName(MEMORY_AGENT_NAME), (_instance, state) =>
      state.storage.put('kodama:alarm:jobs', Date.now() - 1),
    )
    await runDurableObjectAlarm(env.AGENTS.getByName(MEMORY_AGENT_NAME))
  }

  it('reads a range again after an extraction that finished nothing', async () => {
    const member = await newAgentId()
    const workspace = await exports.default.createWorkspace({
      requestId: 'curation-unfinished-create',
      name: 'Unfinished Room',
      memberIds: [member],
    })
    const starts: string[] = []
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (_input, init) => {
      const body = requestBody(init)
      if (!isMemoryAgentRequest(body)) return textResponse('Agent answer')
      if (body.includes(`Job: extract, from workspace ${workspace.workspaceId}`)) {
        starts.push(/entries after (\d+)/.exec(body)?.[1] ?? '')
      }
      return textResponse('Stopped early.')
    })
    try {
      for (const index of [1, 2]) {
        const sent = await exports.default.sendWorkspaceMessage(workspace.workspaceId, {
          requestId: `curation-unfinished-send-${index}`,
          content: `Always use format ${index}.`,
          mentions: [member],
        })
        await waitForTurn(workspace.workspaceId, sent.turns[0]?.turnId ?? '', 'completed')
        await flushExtraction(workspace.workspaceId)
        await expect.poll(() => starts.length, { timeout: 10_000 }).toBe(index)
      }
      expect(starts).toEqual(['0', '0'])
    } finally {
      vi.restoreAllMocks()
    }
  })

  it.each(['pending', 'enqueued', 'deferred'])(
    'resumes %s room feedback when extraction is enabled',
    async (phase) => {
      const member = await newAgentId()
      await updateSettings(member, { memoryPolicy: { remember: true, extract: false } })
      const workspace = await exports.default.createWorkspace({
        requestId: `curation-off-create-${phase}`,
        name: 'No Extraction Room',
        memberIds: [member],
      })
      const extraction = `Job: extract, from workspace ${workspace.workspaceId}`
      let starts = 0
      vi.spyOn(globalThis, 'fetch').mockImplementation(async (_input, init) => {
        const body = requestBody(init)
        if (!isMemoryAgentRequest(body)) return textResponse('Agent answer')
        if (body.includes(extraction)) starts += 1
        return textResponse('Extracted.')
      })
      try {
        const sent = await exports.default.sendWorkspaceMessage(workspace.workspaceId, {
          requestId: 'curation-off-send',
          content: 'Always answer in Japanese.',
          mentions: [member],
        })
        await waitForTurn(workspace.workspaceId, sent.turns[0]?.turnId ?? '', 'completed')
        const room = env.AGENTS.getByName(workspaceObjectName(workspace.workspaceId))
        const throughEntry = await runInDurableObject(room, async (_, state) => {
          const local = await openLocalDb(state.storage)
          const { pendingThrough } = workspaceExtractionState(local, workspace.workspaceId)
          if (phase === 'enqueued')
            setWorkspaceExtractionEnqueued(local, workspace.workspaceId, pendingThrough)
          return pendingThrough
        })
        const queued = await env.AGENTS.getByName(MEMORY_AGENT_NAME).enqueue({
          kind: 'extract',
          sourceKind: 'workspace',
          sourceWorkspaceId: workspace.workspaceId,
          afterEntry: 0,
          throughEntry,
        })
        await flushExtraction(workspace.workspaceId)
        await expect
          .poll(
            async () =>
              (await env.AGENTS.getByName(MEMORY_AGENT_NAME).jobStatus(queued.jobId))?.status,
            { timeout: 10_000 },
          )
          .toBe('settled')
        expect(starts).toBe(0)
        await runInDurableObject(room, (_, state) => state.storage.deleteAlarm())
        if (phase === 'deferred') {
          vi.spyOn(AgentObject.prototype, 'resumeWorkspaceExtraction').mockRejectedValueOnce(
            new Error('Room temporarily unavailable'),
          )
        }
        const saved = await updateSettings(member, {
          memoryPolicy: { remember: true, extract: true },
        })
        expect(saved.apply).toEqual({ state: 'applied', appliedVersion: saved.version })
        if (phase === 'deferred') {
          expect(await runDurableObjectAlarm(room)).toBe(false)
          const agent = env.AGENTS.getByName(member)
          await evictDurableObject(agent)
          await runInDurableObject(agent, async (_, state) => {
            const key = 'kodama:alarm:workspace-extract'
            expect(await state.storage.get(key)).toEqual(expect.any(Number))
            await state.storage.put(key, Date.now() - 1)
          })
          expect(await runDurableObjectAlarm(agent)).toBe(true)
        }
        // The alarm is due at once, so it may already have run on its own.
        await runDurableObjectAlarm(room)
        await expect
          .poll(() =>
            runInDurableObject(room, async (_, state) => {
              const local = await openLocalDb(state.storage)
              return workspaceExtractionState(local, workspace.workspaceId).enqueuedThrough
            }),
          )
          .toBe(throughEntry)
        await runInDurableObject(env.AGENTS.getByName(MEMORY_AGENT_NAME), (_, state) =>
          state.storage.put('kodama:alarm:jobs', Date.now() - 1),
        )
        await runDurableObjectAlarm(env.AGENTS.getByName(MEMORY_AGENT_NAME))
        await expect.poll(() => starts, { timeout: 10_000 }).toBe(1)
      } finally {
        vi.restoreAllMocks()
      }
    },
  )

  it('leaves the entries of an archived room for after it is restored', async () => {
    const member = await newAgentId()
    const workspace = await exports.default.createWorkspace({
      requestId: 'curation-archived-create',
      name: 'Archived Room',
      memberIds: [member],
    })
    const extraction = `Job: extract, from workspace ${workspace.workspaceId}`
    let starts = 0
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (_input, init) => {
      const body = requestBody(init)
      if (!isMemoryAgentRequest(body)) return textResponse('Agent answer')
      if (body.includes(extraction)) starts += 1
      return textResponse('Extracted.')
    })
    try {
      const sent = await exports.default.sendWorkspaceMessage(workspace.workspaceId, {
        requestId: 'curation-archived-send',
        content: 'Always answer in Japanese.',
        mentions: [member],
      })
      await waitForTurn(workspace.workspaceId, sent.turns[0]?.turnId ?? '', 'completed')
      await exports.default.archiveWorkspace(workspace.workspaceId, {
        requestId: 'curation-archived-archive',
      })
      const queued = await env.AGENTS.getByName(MEMORY_AGENT_NAME).enqueue({
        kind: 'extract',
        sourceKind: 'workspace',
        sourceWorkspaceId: workspace.workspaceId,
        afterEntry: 0,
        throughEntry: sent.message.seq,
      })
      await flushExtraction(workspace.workspaceId)
      await expect
        .poll(
          async () =>
            (await env.AGENTS.getByName(MEMORY_AGENT_NAME).jobStatus(queued.jobId))?.status,
          { timeout: 10_000 },
        )
        .toBe('settled')
      expect(starts).toBe(0)
      expect(
        await sourceExtractionCheckpoint(
          memoryDb(env.MEMORY_DB),
          'workspace',
          workspace.workspaceId,
        ),
      ).toBe(0)
      await exports.default.restoreWorkspace(workspace.workspaceId, {
        requestId: 'curation-archived-restore',
      })
      await flushExtraction(workspace.workspaceId)
      await expect.poll(() => starts, { timeout: 10_000 }).toBeGreaterThan(0)
    } finally {
      vi.restoreAllMocks()
    }
  })

  it('corrects a member lesson from another room and explains a multi-message citation', async () => {
    const member = await newAgentId()
    const other = uuidv7()
    const workspace = await exports.default.createWorkspace({
      requestId: 'curation-cross-create',
      name: 'Second Room',
      memberIds: [member],
    })
    const seed = async (scope: 'agent' | 'workspace') => {
      const written = await applyOperation(
        memoryDb(env.MEMORY_DB),
        { opId: uuidv7(), jobId: 'job', runId: 'run', actor: 'test', now: 1 },
        {
          type: 'write',
          record: {
            scope: scope === 'agent' ? `agent:${member}` : `workspace:${other}`,
            kind: 'instruction',
            content: 'Write reports in Japanese.',
            origin: 'extraction',
            sourceKind: 'workspace',
            sourceAgentId: other,
            sourceEntries: { from: 90, to: 90 },
            observedAt: 1,
          },
        },
      )
      if (written.status !== 'applied') throw new Error('seed write failed')
      return written.recordId
    }
    const lesson = await seed('agent')
    const roomRecord = await seed('workspace')
    let seq = 0
    let outputs: string[] = []
    const replace = (oldId: string, from: number, to: number) =>
      toolCallResponse({
        name: 'memory_supersede',
        arguments: {
          oldId,
          oldRevision: 1,
          kind: 'instruction',
          content: 'Write reports in English.',
          sourceEntryFrom: from,
          sourceEntryTo: to,
        },
      })
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (_input, init) => {
      const body = requestBody(init)
      if (!isMemoryAgentRequest(body)) return textResponse('Agent answer')
      if (!body.includes(`Job: extract, from workspace ${workspace.workspaceId}`)) {
        return textResponse('')
      }
      outputs = toolOutputs(body)
      switch (toolResults(body)) {
        case 0:
          return toolCallResponse({ name: 'read_entries', arguments: {} })
        case 1:
          return toolCallResponse({ name: 'memory_search', arguments: { query: 'reports' } })
        case 2:
          return replace(roomRecord, seq, seq)
        case 3:
          return replace(lesson, 1, seq)
        case 4:
          return replace(lesson, seq, seq)
        default:
          return textResponse('Extracted.')
      }
    })
    try {
      for (const index of [1, 2]) {
        const sent = await exports.default.sendWorkspaceMessage(workspace.workspaceId, {
          requestId: `curation-cross-send-${index}`,
          content: 'Write reports in English from now on.',
          mentions: [member],
        })
        await waitForTurn(workspace.workspaceId, sent.turns[0]?.turnId ?? '', 'completed')
        seq = sent.message.seq
      }
      await flushExtraction(workspace.workspaceId)
      await expect.poll(() => outputs.length, { timeout: 10_000 }).toBe(5)
      expect(outputs[1]).toContain(`id=${lesson}`)
      expect(outputs[1]).not.toContain(roomRecord)
      expect(outputs[2]).toContain('belongs to another source')
      expect(outputs[3]).toContain('Cite exactly one operator message')
      expect(outputs[4]).toContain('applied')
      expect(await listActiveRecordContents(memoryDb(env.MEMORY_DB), `agent:${member}`)).toEqual([
        'Write reports in English.',
      ])
    } finally {
      vi.restoreAllMocks()
    }
  })
})
