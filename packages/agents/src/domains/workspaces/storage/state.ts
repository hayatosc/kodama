import { parseEnum } from '../../../shared/reylo.ts'
import { stableArgsJson } from '../../../shared/stable-args-json.ts'
import type {
  ChangeWorkspaceMembersInput,
  InitializeWorkspaceInput,
  SetWorkspaceMemberParticipationInput,
  UpdateWorkspaceInput,
  WorkspaceLifecycleInput,
  WorkspaceState,
} from '../types.ts'
import type { LocalDb } from '../../object-storage/db.ts'
import { queries } from '../../object-storage/queries/index.ts'
import { rewindWorkspaceExtraction } from './extraction-queue.ts'

const WORKSPACE_STATUSES = ['active', 'archived'] as const
const WORKSPACE_PARTICIPATIONS = ['proactive', 'normal', 'quiet', 'mentioned'] as const

function parseWorkspaceState(
  row: {
    workspaceId: string
    name: string
    instructions: string
    status: string
    revision: number
    membershipGeneration: number
    createRequestId: string
    createPayloadJson: string
    createdAt: number
    updatedAt: number
    archivedAt: number | null
  },
  members: {
    agentId: string
    participation: string
    generation: number
  }[],
  stats: { lastMessageSeq: number; readPosition: number; activeTurnCount: number },
): WorkspaceState {
  return {
    workspaceId: row.workspaceId,
    name: row.name,
    instructions: row.instructions,
    status: parseEnum(WORKSPACE_STATUSES, row.status, 'workspace status'),
    revision: row.revision,
    membershipGeneration: row.membershipGeneration,
    memberIds: members.map((member) => member.agentId),
    participations: Object.fromEntries(
      members.map((member) => [
        member.agentId,
        parseEnum(WORKSPACE_PARTICIPATIONS, member.participation, 'workspace participation'),
      ]),
    ),
    memberGenerations: Object.fromEntries(
      members.map((member) => [member.agentId, member.generation]),
    ),
    createRequestId: row.createRequestId,
    createPayloadJson: row.createPayloadJson,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    archivedAt: row.archivedAt,
    lastMessageSeq: stats.lastMessageSeq,
    readPosition: stats.readPosition,
    activeTurnCount: stats.activeTurnCount,
  }
}

export function memberRows(
  db: LocalDb,
): { agentId: string; participation: string; generation: number }[] {
  return queries.listWorkspaceMembers.runSync(db.sql)
}

export function projectionStats(db: LocalDb): {
  lastMessageSeq: number
  readPosition: number
  activeTurnCount: number
} {
  return (
    queries.getWorkspaceProjectionStats.runSync(db.sql) ?? {
      lastMessageSeq: 0,
      readPosition: 0,
      activeTurnCount: 0,
    }
  )
}

export function bumpRevision(db: LocalDb): void {
  queries.bumpWorkspaceRevision.runSync(db.sql)
}

export function workspaceState(db: LocalDb): WorkspaceState | undefined {
  const row = queries.getWorkspace.runSync(db.sql)
  return row === null ? undefined : parseWorkspaceState(row, memberRows(db), projectionStats(db))
}

export function workspaceSnapshot(db: LocalDb): WorkspaceState {
  const state = workspaceState(db)
  if (state === undefined) throw new Error('workspace_not_initialized')
  return state
}

export function workspaceProjectionPendingRevision(db: LocalDb): number {
  return queries.getWorkspaceProjectionPending.runSync(db.sql)?.pendingRevision ?? 0
}

export function clearWorkspaceProjectionPending(db: LocalDb, revision: number): void {
  queries.clearWorkspaceProjectionPending.runSync(db.sql, { revision })
}

export function initializeWorkspace(db: LocalDb, input: InitializeWorkspaceInput): WorkspaceState {
  return db.transactionSync(() => {
    const existing = queries.getWorkspace.runSync(db.sql)
    if (existing !== null) {
      if (
        existing.workspaceId !== input.workspaceId ||
        existing.createRequestId !== input.requestId ||
        existing.createPayloadJson !== input.createPayloadJson
      ) {
        throw new TypeError('Request ID already used for a different workspace edit')
      }
      return workspaceSnapshot(db)
    }
    queries.insertWorkspace.runSync(db.sql, {
      workspaceId: input.workspaceId,
      name: input.name,
      instructions: input.instructions,
      createRequestId: input.requestId,
      createPayloadJson: input.createPayloadJson,
      createdAt: input.createdAt,
    })
    for (const [position, agentId] of input.memberIds.entries()) {
      queries.insertWorkspaceMember.runSync(db.sql, {
        agentId,
        position,
        participation: 'normal',
        generation: 1,
        addedAt: input.createdAt,
      })
    }
    return workspaceSnapshot(db)
  })
}

export function replayRequest(
  db: LocalDb,
  requestId: string,
  kind: string,
  payloadHash: string,
): boolean {
  const row = queries.getWorkspaceRequest.runSync(db.sql, { requestId })
  if (row === null) return false
  if (row.kind !== kind || row.payloadHash !== payloadHash) {
    throw new TypeError('Request ID already used for a different workspace edit')
  }
  return true
}

export function workspaceMembersReplay(
  db: LocalDb,
  input: ChangeWorkspaceMembersInput,
): WorkspaceState | undefined {
  const payloadHash = stableArgsJson({ memberIds: input.memberIds })
  if (!replayRequest(db, input.requestId, 'members', payloadHash)) return undefined
  return workspaceSnapshot(db)
}

export function assertActive(state: WorkspaceState): void {
  if (state.status !== 'active') {
    throw new Error(`workspace_unavailable: ${state.workspaceId} is ${state.status}`)
  }
}

export function updateWorkspace(
  db: LocalDb,
  input: UpdateWorkspaceInput,
  now: number,
): WorkspaceState {
  return db.transactionSync(() => {
    const state = workspaceSnapshot(db)
    const payloadHash = stableArgsJson({
      name: input.name ?? null,
      instructions: input.instructions ?? null,
    })
    if (replayRequest(db, input.requestId, 'update', payloadHash)) return state
    assertActive(state)
    const updatedAt = Math.max(now, state.updatedAt + 1)
    queries.updateWorkspace.runSync(db.sql, {
      name: input.name ?? state.name,
      instructions: input.instructions ?? state.instructions,
      updatedAt,
    })
    queries.insertWorkspaceRequest.runSync(db.sql, {
      requestId: input.requestId,
      kind: 'update',
      payloadHash,
      createdAt: now,
    })
    return workspaceSnapshot(db)
  })
}

export function hasMembers(state: WorkspaceState, memberIds: readonly string[]): boolean {
  const expected = new Set(memberIds)
  return (
    expected.size === state.memberIds.length &&
    state.memberIds.every((agentId) => expected.has(agentId))
  )
}

function assertExpectedMembers(
  state: WorkspaceState,
  expectedMemberIds: readonly string[] | undefined,
): void {
  if (expectedMemberIds !== undefined && !hasMembers(state, expectedMemberIds)) {
    throw new Error(`workspace_members_changed: ${state.workspaceId}`)
  }
}

export function changeWorkspaceMembers(
  db: LocalDb,
  input: ChangeWorkspaceMembersInput,
  now: number,
): WorkspaceState {
  return db.transactionSync(() => {
    const state = workspaceSnapshot(db)
    const payloadHash = stableArgsJson({ memberIds: input.memberIds })
    if (replayRequest(db, input.requestId, 'members', payloadHash)) return state
    assertActive(state)
    assertExpectedMembers(state, input.expectedMemberIds)
    const previous = new Map(
      queries.listWorkspaceMembers.runSync(db.sql).map((row) => [row.agentId, row]),
    )
    const updatedAt = Math.max(now, state.updatedAt + 1)
    const membershipGeneration = state.membershipGeneration + 1
    queries.deleteWorkspaceMembers.runSync(db.sql)
    for (const [position, agentId] of input.memberIds.entries()) {
      const existing = previous.get(agentId)
      queries.insertWorkspaceMember.runSync(db.sql, {
        agentId,
        position,
        participation: existing?.participation ?? 'normal',
        generation: existing?.generation ?? membershipGeneration,
        addedAt: existing?.addedAt ?? now,
      })
    }
    const retained = new Set(input.memberIds)
    const removed = state.memberIds.filter((agentId) => !retained.has(agentId))
    if (removed.length > 0) {
      queries.deleteWorkspaceMemberRollbacks.runSync(db.sql, {
        agentIdsJson: JSON.stringify(removed),
      })
      queries.cancelWorkspaceTurnsForAgents.runSync(db.sql, {
        agentIdsJson: JSON.stringify(removed),
        settledAt: now,
      })
    }
    queries.bumpWorkspaceMembership.runSync(db.sql, { updatedAt })
    queries.insertWorkspaceRequest.runSync(db.sql, {
      requestId: input.requestId,
      kind: 'members',
      payloadHash,
      createdAt: now,
    })
    return workspaceSnapshot(db)
  })
}

export function setWorkspaceMemberParticipation(
  db: LocalDb,
  input: SetWorkspaceMemberParticipationInput,
  now: number,
): WorkspaceState {
  return db.transactionSync(() => {
    const state = workspaceSnapshot(db)
    const payloadHash = stableArgsJson({
      agentId: input.agentId,
      participation: input.participation,
    })
    if (replayRequest(db, input.requestId, 'participation', payloadHash)) return state
    assertActive(state)
    if (!state.memberIds.includes(input.agentId)) {
      throw new TypeError(`workspace_member_unavailable: ${input.agentId} is not a member`)
    }
    queries.updateWorkspaceMemberParticipation.runSync(db.sql, {
      agentId: input.agentId,
      participation: input.participation,
    })
    bumpRevision(db)
    queries.insertWorkspaceRequest.runSync(db.sql, {
      requestId: input.requestId,
      kind: 'participation',
      payloadHash,
      createdAt: now,
    })
    return workspaceSnapshot(db)
  })
}

export function archiveWorkspace(
  db: LocalDb,
  input: WorkspaceLifecycleInput,
  now: number,
): WorkspaceState {
  return db.transactionSync(() => {
    const state = workspaceSnapshot(db)
    if (replayRequest(db, input.requestId, 'archive', '{}')) return state
    if (state.status === 'archived') {
      queries.insertWorkspaceRequest.runSync(db.sql, {
        requestId: input.requestId,
        kind: 'archive',
        payloadHash: '{}',
        createdAt: now,
      })
      return state
    }
    queries.updateWorkspaceStatus.runSync(db.sql, {
      status: 'archived',
      archivedAt: now,
      updatedAt: Math.max(now, state.updatedAt + 1),
    })
    queries.cancelWorkspaceTurns.runSync(db.sql, { settledAt: now })
    queries.cancelSelectingWorkspaceRoutes.runSync(db.sql, { now })
    queries.insertWorkspaceRequest.runSync(db.sql, {
      requestId: input.requestId,
      kind: 'archive',
      payloadHash: '{}',
      createdAt: now,
    })
    return workspaceSnapshot(db)
  })
}

export function restoreWorkspace(
  db: LocalDb,
  input: WorkspaceLifecycleInput,
  now: number,
): WorkspaceState {
  return db.transactionSync(() => {
    const state = workspaceSnapshot(db)
    if (replayRequest(db, input.requestId, 'restore', '{}')) return state
    if (state.status === 'active') {
      queries.insertWorkspaceRequest.runSync(db.sql, {
        requestId: input.requestId,
        kind: 'restore',
        payloadHash: '{}',
        createdAt: now,
      })
      return state
    }
    queries.updateWorkspaceStatus.runSync(db.sql, {
      status: 'active',
      archivedAt: null,
      updatedAt: Math.max(now, state.updatedAt + 1),
    })
    rewindWorkspaceExtraction(db, state.workspaceId)
    queries.insertWorkspaceRequest.runSync(db.sql, {
      requestId: input.requestId,
      kind: 'restore',
      payloadHash: '{}',
      createdAt: now,
    })
    return workspaceSnapshot(db)
  })
}
