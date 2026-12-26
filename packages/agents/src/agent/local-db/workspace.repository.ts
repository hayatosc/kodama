import { parseEnum } from '../../lib/reylo.ts'
import { stableArgsJson } from '../../lib/stable-args-json.ts'
import type {
  ChangeWorkspaceMembersInput,
  InitializeWorkspaceInput,
  UpdateWorkspaceInput,
  WorkspaceLifecycleInput,
  WorkspaceState,
} from '../workspace/types.ts'
import type { LocalDb } from './local.ts'
import { queries } from './queries/index.ts'

const WORKSPACE_STATUSES = ['active', 'archived'] as const

function parseWorkspaceState(
  row: {
    workspaceId: string
    name: string
    instructions: string
    status: string
    revision: number
    createRequestId: string
    createPayloadJson: string
    createdAt: number
    updatedAt: number
    archivedAt: number | null
  },
  memberIds: string[],
): WorkspaceState {
  return {
    workspaceId: row.workspaceId,
    name: row.name,
    instructions: row.instructions,
    status: parseEnum(WORKSPACE_STATUSES, row.status, 'workspace status'),
    revision: row.revision,
    memberIds,
    createRequestId: row.createRequestId,
    createPayloadJson: row.createPayloadJson,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    archivedAt: row.archivedAt,
  }
}

function memberIds(db: LocalDb): string[] {
  return queries.listWorkspaceMembers.runSync(db.sql).map((row) => row.agentId)
}

export function workspaceState(db: LocalDb): WorkspaceState | undefined {
  const row = queries.getWorkspace.runSync(db.sql)
  return row === null ? undefined : parseWorkspaceState(row, memberIds(db))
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
        addedAt: input.createdAt,
      })
    }
    return workspaceSnapshot(db)
  })
}

function replayRequest(db: LocalDb, requestId: string, kind: string, payloadHash: string): boolean {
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

function assertActive(state: WorkspaceState): void {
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

function assertExpectedMembers(
  state: WorkspaceState,
  expectedMemberIds: readonly string[] | undefined,
): void {
  if (expectedMemberIds === undefined) return
  const expected = new Set(expectedMemberIds)
  if (
    expected.size !== state.memberIds.length ||
    state.memberIds.some((agentId) => !expected.has(agentId))
  ) {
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
      queries.listWorkspaceMembers.runSync(db.sql).map((row) => [row.agentId, row.addedAt]),
    )
    const updatedAt = Math.max(now, state.updatedAt + 1)
    queries.deleteWorkspaceMembers.runSync(db.sql)
    for (const [position, agentId] of input.memberIds.entries()) {
      queries.insertWorkspaceMember.runSync(db.sql, {
        agentId,
        position,
        addedAt: previous.get(agentId) ?? now,
      })
    }
    queries.updateWorkspace.runSync(db.sql, {
      name: state.name,
      instructions: state.instructions,
      updatedAt,
    })
    queries.insertWorkspaceRequest.runSync(db.sql, {
      requestId: input.requestId,
      kind: 'members',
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
    queries.insertWorkspaceRequest.runSync(db.sql, {
      requestId: input.requestId,
      kind: 'restore',
      payloadHash: '{}',
      createdAt: now,
    })
    return workspaceSnapshot(db)
  })
}
