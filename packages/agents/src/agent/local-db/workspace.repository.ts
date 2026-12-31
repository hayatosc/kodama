import * as v from 'valibot'
import { parseEnum, parseJsonValue } from '../../lib/reylo.ts'
import { stableArgsJson } from '../../lib/stable-args-json.ts'
import { uuidv7 } from '../../lib/uuid.ts'
import type {
  ChangeWorkspaceMembersInput,
  WorkspaceExtractionPage,
  WorkspaceEvidenceSource,
  WorkspaceEvidenceQuote,
  InitializeWorkspaceInput,
  MarkWorkspaceReadInput,
  RetryWorkspaceTurnInput,
  SetWorkspaceMemberParticipationInput,
  StopWorkspaceInput,
  UpdateWorkspaceInput,
  WorkspaceHistoryInput,
  WorkspaceHistoryState,
  WorkspaceLifecycleInput,
  WorkspaceMessageRecord,
  WorkspaceSendState,
  WorkspaceState,
  WorkspaceStopState,
  WorkspaceTurnRecord,
  WorkspaceWorkLink,
} from '../workspace/types.ts'
import type { WorkspaceMessageFile } from '../../protocol.ts'
import type { LocalDb } from './local.ts'
import { queries } from './queries/index.ts'

const WORKSPACE_STATUSES = ['active', 'archived'] as const
const WORKSPACE_ACTOR_KINDS = ['operator', 'agent', 'system'] as const
const WORKSPACE_TURN_STATES = ['pending', 'running', 'completed', 'failed', 'cancelled'] as const
const WORKSPACE_PARTICIPATIONS = ['proactive', 'normal', 'quiet', 'mentioned'] as const

const MessageFiles = v.array(v.object({ fileId: v.string(), filename: v.string() }))

interface WorkspaceMessageRow {
  seq: number
  messageId: string
  requestId: string
  payloadHash: string
  workId: string | null
  workReportReceipt: string | null
  actorKind: string
  actorAgentId: string | null
  actorDisplayName: string | null
  actorAvatarJson: string | null
  content: string
  context: string | null
  filesJson: string | null
  mentionsJson: string
  everyone: number
  silence: number
  replyToMessageId: string | null
  turnId: string | null
  createdAt: number
}

interface WorkspaceTurnRow {
  turnId: string
  messageId: string
  agentId: string
  state: string
  attempt: number
  createdAt: number
  startedAt: number | null
  settledAt: number | null
  error: string | null
  resultMessageId: string | null
  retryOfTurnId: string | null
  partialText: string
  roundId: string
  slot: number
  memberGeneration: number
  optional: number
  declined: number
}

function parseMessage(row: WorkspaceMessageRow): WorkspaceMessageRecord {
  return {
    seq: row.seq,
    messageId: row.messageId,
    requestId: row.requestId,
    payloadHash: row.payloadHash,
    ...(row.workId === null ? {} : { workId: row.workId }),
    actorKind: parseEnum(WORKSPACE_ACTOR_KINDS, row.actorKind, 'workspace actor kind'),
    actorAgentId: row.actorAgentId,
    actorDisplayName: row.actorDisplayName,
    actorAvatarJson: row.actorAvatarJson,
    content: row.content,
    context: row.context,
    files: row.filesJson === null ? [] : v.parse(MessageFiles, parseJsonValue(row.filesJson)),
    mentions: parseMentions(row.mentionsJson),
    everyone: row.everyone !== 0,
    silence: row.silence !== 0,
    replyToMessageId: row.replyToMessageId,
    turnId: row.turnId,
    createdAt: row.createdAt,
  }
}

function parseMentions(raw: string): string[] {
  const value: unknown = parseJsonValue(raw)
  if (!Array.isArray(value) || value.some((item) => typeof item !== 'string')) {
    throw new TypeError('workspace_mentions_invalid')
  }
  return value
}

function parseTurn(row: WorkspaceTurnRow): WorkspaceTurnRecord {
  return {
    ...row,
    state: parseEnum(WORKSPACE_TURN_STATES, row.state, 'workspace turn state'),
    optional: row.optional !== 0,
    declined: row.declined !== 0,
  }
}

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

function memberRows(db: LocalDb): { agentId: string; participation: string; generation: number }[] {
  return queries.listWorkspaceMembers.runSync(db.sql)
}

function projectionStats(db: LocalDb): {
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

function hasMembers(state: WorkspaceState, memberIds: readonly string[]): boolean {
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

export function workspaceMessageByRequest(
  db: LocalDb,
  requestId: string,
): WorkspaceMessageRecord | undefined {
  const row = queries.getWorkspaceMessageByRequest.runSync(db.sql, { requestId })
  return row === null ? undefined : parseMessage(row)
}

export function workspaceMessageById(
  db: LocalDb,
  messageId: string,
): WorkspaceMessageRecord | undefined {
  const row = queries.getWorkspaceMessageById.runSync(db.sql, { messageId })
  return row === null ? undefined : parseMessage(row)
}

function turnsByMessage(db: LocalDb, messageId: string): WorkspaceTurnRecord[] {
  return queries.listWorkspaceTurnsByMessage.runSync(db.sql, { messageId }).map(parseTurn)
}

function turnsForMessages(db: LocalDb, messageIds: readonly string[]): WorkspaceTurnRecord[] {
  if (messageIds.length === 0) return []
  return queries.listWorkspaceTurnsForMessages
    .runSync(db.sql, { messageIdsJson: JSON.stringify(messageIds) })
    .map(parseTurn)
}

function workspaceTurnById(db: LocalDb, turnId: string): WorkspaceTurnRecord | undefined {
  const row = queries.getWorkspaceTurnById.runSync(db.sql, { turnId })
  return row === null ? undefined : parseTurn(row)
}

export function workspaceTurn(db: LocalDb, turnId: string): WorkspaceTurnRecord | undefined {
  return workspaceTurnById(db, turnId)
}

function latestTurnForAgent(
  db: LocalDb,
  messageId: string,
  agentId: string,
): WorkspaceTurnRecord | undefined {
  const row = queries.getLatestWorkspaceTurn.runSync(db.sql, { messageId, agentId })
  return row === null ? undefined : parseTurn(row)
}

export function workspaceSendReplay(
  db: LocalDb,
  requestId: string,
  payloadHash: string,
  previousHash?: string,
): WorkspaceSendState | undefined {
  const existing = workspaceMessageByRequest(db, requestId)
  if (existing === undefined) return undefined
  if (existing.payloadHash !== payloadHash && existing.payloadHash !== previousHash) {
    throw new TypeError('Request ID already used for a different workspace message')
  }
  const turns = turnsByMessage(db, existing.messageId)
  const route = workspaceRoute(db, existing.messageId)
  const routing = route?.state === 'selecting' || route?.state === 'planning'
  const routeSettled =
    route === undefined || route.state === 'cancelled' || route.state === 'failed'
  return {
    message: existing,
    turns,
    needsMemberSelection: !existing.silence && turns.length === 0 && routeSettled,
    created: false,
    routing,
  }
}

export function workspaceWorkReportReceipt(
  db: LocalDb,
  input: { workId: string; receipt: string; payloadHash: string },
): WorkspaceMessageRecord | undefined {
  const row = queries.getWorkspaceWorkReportMessage.runSync(db.sql, {
    workId: input.workId,
    receipt: input.receipt,
  })
  if (row === null) return undefined
  const message = parseMessage(row)
  if (message.payloadHash !== input.payloadHash) {
    throw new TypeError('workspace_work_report_rejected:receipt_conflict')
  }
  return message
}

export function publishWorkspaceReport(
  db: LocalDb,
  input: {
    workId: string
    receipt: string
    messageId: string
    workspaceId: string
    authorAgentId: string
    authorDisplayName: string
    memberGeneration: number
    sourceMessageId: string
    content: string
    payloadHash: string
    expectedRevision: number
    createdAt: number
  },
): { created: boolean; message: WorkspaceMessageRecord } {
  return db.transactionSync(() => {
    const existing = workspaceWorkReportReceipt(db, input)
    if (existing !== undefined) return { created: false, message: existing }
    const state = workspaceSnapshot(db)
    if (state.workspaceId !== input.workspaceId) {
      throw new TypeError('workspace_work_report_rejected:workspace_mismatch')
    }
    assertActive(state)
    if (state.revision < input.expectedRevision) {
      throw new TypeError('workspace_work_report_rejected:stale_revision')
    }
    if (
      !state.memberIds.includes(input.authorAgentId) ||
      (state.memberGenerations[input.authorAgentId] ?? 1) !== input.memberGeneration
    ) {
      throw new TypeError('workspace_work_report_rejected:member_unavailable')
    }
    const source = workspaceMessageById(db, input.sourceMessageId)
    if (source === undefined || source.actorKind !== 'operator') {
      throw new TypeError('workspace_work_report_rejected:source_unavailable')
    }
    const messageRow = queries.insertWorkspaceMessage.runSync(db.sql, {
      messageId: input.messageId,
      requestId: input.messageId,
      payloadHash: input.payloadHash,
      workId: input.workId,
      workReportReceipt: input.receipt,
      actorKind: 'agent',
      actorAgentId: input.authorAgentId,
      actorDisplayName: input.authorDisplayName,
      actorAvatarJson: null,
      content: input.content,
      context: null,
      filesJson: null,
      mentionsJson: '[]',
      everyone: 0,
      silence: 1,
      replyToMessageId: input.sourceMessageId,
      turnId: null,
      createdAt: input.createdAt,
    })
    if (messageRow === null) throw new Error('workspace_message_insert_failed')
    bumpRevision(db)
    return { created: true, message: parseMessage(messageRow) }
  })
}

export function sendWorkspaceMessage(
  db: LocalDb,
  input: {
    requestId: string
    messageId: string
    payloadHash: string
    content: string
    context?: string
    files?: readonly WorkspaceMessageFile[]
    mentions: string[]
    everyone: boolean
    silence?: boolean
    replyToMessageId: string | null
    targetAgentIds: string[]
    routingCandidates?: string[]
    routingGenerations?: Record<string, number>
    /** Members the target was inferred from, when the operator named none. */
    inferredFromMemberIds?: string[]
    createdAt: number
  },
): WorkspaceSendState {
  return db.transactionSync(() => {
    const replayed = workspaceSendReplay(db, input.requestId, input.payloadHash)
    if (replayed !== undefined) return replayed
    if (queries.getWorkspaceRequest.runSync(db.sql, { requestId: input.requestId }) !== null) {
      throw new TypeError('Request ID already used for a different workspace edit')
    }
    const state = workspaceSnapshot(db)
    assertActive(state)
    if (
      input.silence !== true &&
      input.routingCandidates === undefined &&
      input.targetAgentIds.length === 0
    ) {
      throw new TypeError('workspace_member_selection_required: no eligible recipients')
    }
    const targetAgentIds =
      input.inferredFromMemberIds !== undefined && !hasMembers(state, input.inferredFromMemberIds)
        ? []
        : input.targetAgentIds
    for (const agentId of targetAgentIds) {
      if (!state.memberIds.includes(agentId)) {
        throw new TypeError(`workspace_member_unavailable: ${agentId} is not a member`)
      }
    }
    const cancelledTurns = queries.cancelPendingOptionalWorkspaceTurns
      .runSync(db.sql, { settledAt: input.createdAt })
      .map(parseTurn)
    const messageRow = queries.insertWorkspaceMessage.runSync(db.sql, {
      messageId: input.messageId,
      requestId: input.requestId,
      payloadHash: input.payloadHash,
      workId: null,
      workReportReceipt: null,
      actorKind: 'operator',
      actorAgentId: null,
      actorDisplayName: null,
      actorAvatarJson: null,
      content: input.content,
      context: input.context ?? null,
      filesJson: input.files?.length ? JSON.stringify(input.files) : null,
      mentionsJson: JSON.stringify(input.mentions),
      everyone: input.everyone ? 1 : 0,
      silence: input.silence === true ? 1 : 0,
      replyToMessageId: input.replyToMessageId,
      turnId: null,
      createdAt: input.createdAt,
    })
    if (messageRow === null) throw new Error('workspace_message_insert_failed')
    queries.insertWorkspaceRequest.runSync(db.sql, {
      requestId: input.requestId,
      kind: 'send',
      payloadHash: input.payloadHash,
      createdAt: input.createdAt,
    })
    const message = parseMessage(messageRow)
    if (input.routingCandidates !== undefined) {
      queries.insertWorkspaceRoute.runSync(db.sql, {
        messageId: message.messageId,
        candidatesJson: JSON.stringify(input.routingCandidates),
        generationsJson: JSON.stringify(
          Object.fromEntries(
            input.routingCandidates.map((agentId) => [
              agentId,
              input.routingGenerations?.[agentId] ?? state.memberGenerations[agentId] ?? 1,
            ]),
          ),
        ),
        now: input.createdAt,
      })
      markWorkspaceExtractionPending(db, state.workspaceId, message.seq, input.createdAt + 5000)
      bumpRevision(db)
      return {
        message,
        turns: [],
        needsMemberSelection: false,
        created: true,
        routing: true,
        ...(cancelledTurns.length === 0 ? {} : { cancelledTurns }),
      }
    }
    const turns: WorkspaceTurnRecord[] = []
    for (const [index, agentId] of targetAgentIds.entries()) {
      const turnRow = queries.insertWorkspaceTurn.runSync(db.sql, {
        turnId: uuidv7(input.createdAt + index),
        messageId: message.messageId,
        agentId,
        state: 'pending',
        attempt: 1,
        createdAt: input.createdAt,
        retryOfTurnId: null,
        roundId: message.messageId,
        slot: index,
        memberGeneration: state.memberGenerations[agentId] ?? 1,
        optional: 0,
      })
      if (turnRow === null) throw new Error('workspace_turn_insert_failed')
      turns.push(parseTurn(turnRow))
    }
    markWorkspaceExtractionPending(db, state.workspaceId, message.seq, input.createdAt + 5000)
    bumpRevision(db)
    return {
      message,
      turns,
      needsMemberSelection: input.silence === true ? false : turns.length === 0,
      created: true,
      routing: false,
      ...(cancelledTurns.length === 0 ? {} : { cancelledTurns }),
    }
  })
}

export function cancelWorkspaceTurn(
  db: LocalDb,
  turnId: string,
  now: number,
): WorkspaceTurnRecord | undefined {
  return db.transactionSync(() => {
    const row = queries.cancelWorkspaceTurn.runSync(db.sql, { turnId, settledAt: now })
    if (row === null) return undefined
    bumpRevision(db)
    return parseTurn(row)
  })
}

export function stopWorkspaceTurns(
  db: LocalDb,
  input: StopWorkspaceInput,
  now: number,
): WorkspaceStopState {
  return db.transactionSync(() => {
    if (input.turnId !== undefined) {
      const target = workspaceTurnById(db, input.turnId)
      if (target === undefined) throw new TypeError(`Unknown workspace turn: ${input.turnId}`)
      if (target.state !== 'pending' && target.state !== 'running') {
        return { stoppedTurnIds: [], turns: [] }
      }
      const targets = queries.listWorkspaceTurnsByMessage
        .runSync(db.sql, { messageId: target.messageId })
        .map(parseTurn)
        .filter(
          (turn) =>
            (turn.state === 'pending' || turn.state === 'running') &&
            (turn.turnId === target.turnId ||
              (turn.roundId === target.roundId && turn.slot > target.slot && turn.attempt === 1)),
        )
      const stopped: WorkspaceTurnRecord[] = []
      for (const turn of targets) {
        const stoppedRow = queries.cancelWorkspaceTurn.runSync(db.sql, {
          turnId: turn.turnId,
          settledAt: now,
        })
        if (stoppedRow !== null) stopped.push(parseTurn(stoppedRow))
      }
      if (stopped.length === 0) return { stoppedTurnIds: [], turns: [] }
      bumpRevision(db)
      return { stoppedTurnIds: stopped.map((turn) => turn.turnId), turns: stopped }
    }
    const turns = queries.cancelWorkspaceTurns
      .runSync(db.sql, { settledAt: now })
      .map(parseTurn)
      .sort(
        (left, right) =>
          left.createdAt - right.createdAt || left.turnId.localeCompare(right.turnId),
      )
    const cancelledRoutes = queries.cancelSelectingWorkspaceRoutes.runSync(db.sql, { now })
    if (turns.length > 0 || cancelledRoutes.length > 0) bumpRevision(db)
    return {
      stoppedTurnIds: turns.map((turn) => turn.turnId),
      turns,
      ...(cancelledRoutes.length === 0
        ? {}
        : { cancelledRouteMessageIds: cancelledRoutes.map((route) => route.messageId) }),
    }
  })
}

export function workspaceRetryReplay(
  db: LocalDb,
  input: RetryWorkspaceTurnInput,
): WorkspaceTurnRecord | undefined {
  const row = queries.getWorkspaceRequest.runSync(db.sql, { requestId: input.requestId })
  if (row === null) return undefined
  const payloadHash = stableArgsJson({ turnId: input.turnId })
  if (row.kind !== 'retry' || row.payloadHash !== payloadHash) {
    throw new TypeError('Request ID already used for a different workspace retry')
  }
  if (row.resultId === null) throw new Error('workspace_retry_result_missing')
  const turn = workspaceTurnById(db, row.resultId)
  if (turn === undefined) throw new Error('workspace_retry_result_missing')
  return turn
}

export function workspaceMessageAddresses(
  db: LocalDb,
  message: WorkspaceMessageRecord,
  agentId: string,
): boolean {
  if (message.everyone || message.mentions.includes(agentId)) return true
  if (message.replyToMessageId === null) return false
  const target = workspaceMessageById(db, message.replyToMessageId)
  return target?.actorKind === 'agent' && target.actorAgentId === agentId
}

export function workspaceMessageIsForOthers(
  db: LocalDb,
  message: WorkspaceMessageRecord,
  agentId: string,
): boolean {
  if (workspaceMessageAddresses(db, message, agentId)) return false
  if (message.mentions.length > 0) return true
  if (message.replyToMessageId === null) return false
  return workspaceMessageById(db, message.replyToMessageId)?.actorKind === 'agent'
}

export function retryableWorkspaceTurn(
  db: LocalDb,
  turnId: string,
): { state: WorkspaceState; turn: WorkspaceTurnRecord } {
  const state = workspaceSnapshot(db)
  assertActive(state)
  const turn = workspaceTurnById(db, turnId)
  if (turn === undefined) throw new TypeError(`Unknown workspace turn: ${turnId}`)
  if (turn.state !== 'failed' && turn.state !== 'cancelled') {
    throw new TypeError(`turn_not_retryable: ${turnId} is ${turn.state}`)
  }
  if (turn.declined) throw new TypeError(`turn_not_retryable: ${turnId} was declined`)
  const latest = latestTurnForAgent(db, turn.messageId, turn.agentId)
  if (latest?.turnId !== turn.turnId) {
    throw new TypeError(`turn_not_retryable: ${turnId} is not the latest attempt`)
  }
  if (!state.memberIds.includes(turn.agentId)) {
    throw new TypeError(`workspace_member_unavailable: ${turn.agentId} is not a member`)
  }
  const trigger = workspaceMessageById(db, turn.messageId)
  if (
    state.participations[turn.agentId] === 'mentioned' &&
    (trigger === undefined || !workspaceMessageAddresses(db, trigger, turn.agentId))
  ) {
    throw new TypeError(`workspace_member_mentioned_only: ${turn.agentId} replies only when named`)
  }
  if (turn.optional) {
    if (latestPrimaryTurn(db, turn.messageId)?.state !== 'completed') {
      throw new TypeError(`turn_not_retryable: ${turnId} has no completed primary`)
    }
    const latestOperatorSeq = queries.latestOperatorWorkspaceSeq.runSync(db.sql)?.seq ?? 0
    if (trigger !== undefined && latestOperatorSeq > trigger.seq) {
      throw new TypeError(`turn_not_retryable: ${turnId} was superseded`)
    }
  }
  return { state, turn }
}

export function retryWorkspaceTurnResult(
  db: LocalDb,
  input: RetryWorkspaceTurnInput,
  now: number,
): { turn: WorkspaceTurnRecord; created: boolean } {
  return db.transactionSync(() => {
    const replayed = workspaceRetryReplay(db, input)
    if (replayed !== undefined) return { turn: replayed, created: false }
    const { state, turn } = retryableWorkspaceTurn(db, input.turnId)
    const turnRow = queries.insertWorkspaceTurn.runSync(db.sql, {
      turnId: uuidv7(now),
      messageId: turn.messageId,
      agentId: turn.agentId,
      state: 'pending',
      attempt: turn.attempt + 1,
      createdAt: now,
      retryOfTurnId: turn.turnId,
      roundId: turn.roundId === '' ? turn.messageId : turn.roundId,
      slot: turn.slot,
      memberGeneration: state.memberGenerations[turn.agentId] ?? 1,
      optional: turn.optional ? 1 : 0,
    })
    if (turnRow === null) throw new Error('workspace_turn_insert_failed')
    const created = parseTurn(turnRow)
    queries.insertWorkspaceRequestResult.runSync(db.sql, {
      requestId: input.requestId,
      kind: 'retry',
      payloadHash: stableArgsJson({ turnId: input.turnId }),
      createdAt: now,
      resultId: created.turnId,
    })
    bumpRevision(db)
    return { turn: created, created: true }
  })
}

export function retryWorkspaceTurn(
  db: LocalDb,
  input: RetryWorkspaceTurnInput,
  now: number,
): WorkspaceTurnRecord {
  return retryWorkspaceTurnResult(db, input, now).turn
}

export function workspaceHistory(db: LocalDb, input: WorkspaceHistoryInput): WorkspaceHistoryState {
  const rows =
    input.before === undefined
      ? queries.listWorkspaceMessages.runSync(db.sql, { limit: input.limit + 1 })
      : queries.listWorkspaceMessagesBefore.runSync(db.sql, {
          before: input.before,
          limit: input.limit + 1,
        })
  const hasMore = rows.length > input.limit
  const selected = hasMore ? rows.slice(0, input.limit) : rows
  const messages = selected.map(parseMessage).reverse()
  const turns = turnsForMessages(
    db,
    messages.map((message) => message.messageId),
  )
  const oldest = messages[0]
  return {
    messages,
    turns,
    routingMessageIds: pendingWorkspaceRoutes(db),
    ...(hasMore && oldest !== undefined ? { nextBefore: oldest.seq } : {}),
    readPosition: workspaceReadPosition(db, 'operator'),
  }
}

export function workspaceReadPosition(db: LocalDb, readerId: string): number {
  return queries.getWorkspaceRead.runSync(db.sql, { readerId })?.lastReadSeq ?? 0
}

export function markWorkspaceRead(db: LocalDb, input: MarkWorkspaceReadInput, now: number): number {
  return db.transactionSync(() => {
    const latest = queries.getLatestWorkspaceSeq.runSync(db.sql)?.seq ?? 0
    const target = Math.min(input.lastReadSeq, latest)
    const previous = workspaceReadPosition(db, 'operator')
    queries.upsertWorkspaceRead.runSync(db.sql, {
      readerId: 'operator',
      lastReadSeq: target,
      updatedAt: now,
    })
    if (target !== previous) bumpRevision(db)
    return workspaceReadPosition(db, 'operator')
  })
}

export function startWorkspaceTurn(
  db: LocalDb,
  turnId: string,
  now: number,
): WorkspaceTurnRecord | undefined {
  return db.transactionSync(() => {
    const state = workspaceSnapshot(db)
    if (state.status !== 'active') return undefined
    const turn = workspaceTurnById(db, turnId)
    if (turn === undefined || state.memberGenerations[turn.agentId] !== turn.memberGeneration) {
      return undefined
    }
    if (turn.optional && latestPrimaryTurn(db, turn.messageId)?.state !== 'completed') {
      return undefined
    }
    const row = queries.startWorkspaceTurn.runSync(db.sql, { turnId, startedAt: now })
    return row === null ? undefined : parseTurn(row)
  })
}

export function failWorkspaceTurn(
  db: LocalDb,
  turnId: string,
  error: string,
  now: number,
): WorkspaceTurnRecord | undefined {
  const row = queries.failWorkspaceTurn.runSync(db.sql, { turnId, error, settledAt: now })
  if (row === null) return undefined
  bumpRevision(db)
  return parseTurn(row)
}

export function completeWorkspaceTurn(
  db: LocalDb,
  input: {
    turnId: string
    messageId: string
    requestId: string
    payloadHash: string
    actorAgentId: string
    actorDisplayName: string | null
    actorAvatarJson: string | null
    content: string
    replyToMessageId: string | null
    createdAt: number
  },
): { message: WorkspaceMessageRecord; turn: WorkspaceTurnRecord } | undefined {
  return db.transactionSync(() => {
    const turn = workspaceTurnById(db, input.turnId)
    if (turn === undefined || turn.state !== 'running') return undefined
    const state = workspaceSnapshot(db)
    if (
      state.status !== 'active' ||
      state.memberGenerations[turn.agentId] !== turn.memberGeneration
    ) {
      return undefined
    }
    const existing = workspaceMessageByRequest(db, input.requestId)
    if (existing !== undefined) {
      if (existing.payloadHash !== input.payloadHash) {
        throw new TypeError('Request ID already used for a different workspace message')
      }
      return { message: existing, turn }
    }
    const messageRow = queries.insertWorkspaceMessage.runSync(db.sql, {
      messageId: input.messageId,
      requestId: input.requestId,
      payloadHash: input.payloadHash,
      workId: null,
      workReportReceipt: null,
      actorKind: 'agent',
      actorAgentId: input.actorAgentId,
      actorDisplayName: input.actorDisplayName,
      actorAvatarJson: input.actorAvatarJson,
      content: input.content,
      context: null,
      filesJson: null,
      mentionsJson: '[]',
      everyone: 0,
      silence: 0,
      replyToMessageId: input.replyToMessageId,
      turnId: input.turnId,
      createdAt: input.createdAt,
    })
    if (messageRow === null) throw new Error('workspace_message_insert_failed')
    const message = parseMessage(messageRow)
    const completedRow = queries.completeWorkspaceTurn.runSync(db.sql, {
      turnId: input.turnId,
      settledAt: input.createdAt,
      resultMessageId: message.messageId,
    })
    if (completedRow === null) throw new Error('workspace_turn_complete_failed')
    const workspace = workspaceState(db)
    if (workspace !== undefined) {
      extendWorkspaceExtractionPending(db, workspace.workspaceId, message.seq)
    }
    bumpRevision(db)
    return { message, turn: parseTurn(completedRow) }
  })
}

export function workspacePromptMessages(
  db: LocalDb,
  upToSeq: number,
  triggerMessageId: string,
  limit: number,
): WorkspaceMessageRecord[] {
  const triggerRow = queries.getWorkspaceMessageById.runSync(db.sql, {
    messageId: triggerMessageId,
  })
  const trigger = triggerRow === null ? undefined : parseMessage(triggerRow)
  const remaining = Math.max(0, limit - (trigger === undefined ? 0 : 1))
  const rows =
    remaining === 0
      ? []
      : queries.listWorkspaceMessagesUpTo.runSync(db.sql, {
          upToSeq,
          triggerMessageId,
          limit: remaining,
        })
  const messages = [
    ...(trigger === undefined ? [] : [trigger]),
    ...rows.map(parseMessage).reverse(),
  ]
  const seqById = new Map(messages.map((message) => [message.messageId, message.seq]))
  const targetSeqById = new Map(rows.map((row) => [row.messageId, row.replyTargetSeq]))
  return messages.toSorted((left, right) => {
    const leftKey =
      left.actorKind === 'agent' && left.replyToMessageId !== null
        ? (targetSeqById.get(left.messageId) ?? seqById.get(left.replyToMessageId) ?? left.seq) +
          0.5
        : left.seq
    const rightKey =
      right.actorKind === 'agent' && right.replyToMessageId !== null
        ? (targetSeqById.get(right.messageId) ?? seqById.get(right.replyToMessageId) ?? right.seq) +
          0.5
        : right.seq
    return leftKey - rightKey || left.seq - right.seq
  })
}

export function activeWorkspaceTurns(db: LocalDb): WorkspaceTurnRecord[] {
  return queries.listWorkspaceActiveTurns.runSync(db.sql).map(parseTurn)
}

export function recoverRunningWorkspaceTurns(
  db: LocalDb,
  now: number,
): { turnId: string; agentId: string }[] {
  return db.transactionSync(() => {
    const recovered = queries.recoverRunningWorkspaceTurns
      .runSync(db.sql, { settledAt: now, error: 'workspace_turn_interrupted' })
      .map((row) => ({ turnId: row.turnId, agentId: row.agentId }))
    if (recovered.length > 0) bumpRevision(db)
    return recovered
  })
}

export function applyWorkspaceTurnDelta(
  db: LocalDb,
  turnId: string,
  delta: string,
  offset: number,
  fullText: string,
): { delta: string; partialText: string } | undefined {
  return db.transactionSync(() => {
    const turn = workspaceTurnById(db, turnId)
    if (turn === undefined || turn.state !== 'running') return undefined
    const state = workspaceSnapshot(db)
    if (
      state.status !== 'active' ||
      state.memberGenerations[turn.agentId] !== turn.memberGeneration
    ) {
      return undefined
    }
    const current = turn.partialText
    let next = current
    let published = ''
    if (offset === current.length) {
      next = current + delta
      published = delta
    } else if (offset < current.length && current.slice(offset, offset + delta.length) === delta) {
      return { delta: '', partialText: current }
    } else if (fullText.startsWith(current)) {
      next = fullText
      published = fullText.slice(current.length)
    } else if (current.startsWith(fullText)) {
      return { delta: '', partialText: current }
    } else {
      return undefined
    }
    if (published.length === 0) return { delta: '', partialText: current }
    queries.setWorkspaceTurnPartial.runSync(db.sql, { turnId, partialText: next })
    return { delta: published, partialText: next }
  })
}

export function resetWorkspaceTurnPartial(db: LocalDb, turnId: string): boolean {
  return db.transactionSync(() => {
    const turn = workspaceTurnById(db, turnId)
    if (turn === undefined || turn.state !== 'running') return false
    const state = workspaceSnapshot(db)
    if (
      state.status !== 'active' ||
      state.memberGenerations[turn.agentId] !== turn.memberGeneration
    ) {
      return false
    }
    return queries.clearWorkspaceTurnPartial.runSync(db.sql, { turnId }) !== null
  })
}

export interface WorkspaceRouteRecord {
  messageId: string
  state: 'selecting' | 'planning' | 'planned' | 'cancelled' | 'failed'
  candidates: string[]
  generations: Record<string, number>
  selected: { primaryAgentId: string; optionalAgentId?: string } | null
  createdAt: number
  updatedAt: number
}

function parseRoute(row: {
  messageId: string
  state: string
  candidatesJson: string
  generationsJson: string
  selectedJson: string | null
  createdAt: number
  updatedAt: number
}): WorkspaceRouteRecord {
  const candidates = parseJsonValue(row.candidatesJson)
  if (!Array.isArray(candidates) || candidates.some((item) => typeof item !== 'string')) {
    throw new TypeError('workspace_route_candidates_invalid')
  }
  const generationsValue = parseJsonValue(row.generationsJson)
  const generations: Record<string, number> =
    typeof generationsValue === 'object' &&
    generationsValue !== null &&
    !Array.isArray(generationsValue)
      ? Object.fromEntries(
          Object.entries(generationsValue).filter(
            (entry): entry is [string, number] => typeof entry[1] === 'number',
          ),
        )
      : {}
  const selectedValue = row.selectedJson === null ? null : parseJsonValue(row.selectedJson)
  const selected =
    selectedValue === null || typeof selectedValue !== 'object' || selectedValue === undefined
      ? null
      : (() => {
          if (
            !('primaryAgentId' in selectedValue) ||
            typeof selectedValue.primaryAgentId !== 'string'
          ) {
            throw new TypeError('workspace_route_selection_invalid')
          }
          const optionalAgentId =
            'optionalAgentId' in selectedValue && typeof selectedValue.optionalAgentId === 'string'
              ? selectedValue.optionalAgentId
              : undefined
          return {
            primaryAgentId: selectedValue.primaryAgentId,
            ...(optionalAgentId === undefined ? {} : { optionalAgentId }),
          }
        })()
  return {
    messageId: row.messageId,
    state: parseEnum(
      ['selecting', 'planning', 'planned', 'cancelled', 'failed'] as const,
      row.state,
      'workspace route state',
    ),
    candidates,
    generations,
    selected,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  }
}

export function workspaceRoute(db: LocalDb, messageId: string): WorkspaceRouteRecord | undefined {
  const row = queries.getWorkspaceRoute.runSync(db.sql, { messageId })
  return row === null ? undefined : parseRoute(row)
}

export function selectingWorkspaceRoutes(db: LocalDb): string[] {
  return queries.listSelectingWorkspaceRoutes.runSync(db.sql).map((row) => row.messageId)
}

export function planningWorkspaceRoutes(db: LocalDb): string[] {
  return queries.listPlanningWorkspaceRoutes.runSync(db.sql).map((row) => row.messageId)
}

export function pendingWorkspaceRoutes(db: LocalDb): string[] {
  return queries.listPendingWorkspaceRoutes.runSync(db.sql).map((row) => row.messageId)
}

export function claimWorkspaceRoute(db: LocalDb, messageId: string, now: number): boolean {
  return queries.claimWorkspaceRoute.runSync(db.sql, { messageId, now }) !== null
}

export function cancelOptionalTurnsForMessage(
  db: LocalDb,
  messageId: string,
  now: number,
): WorkspaceTurnRecord[] {
  return db.transactionSync(() => {
    const turns = queries.cancelPendingOptionalWorkspaceTurnsForMessage
      .runSync(db.sql, { messageId, settledAt: now })
      .map(parseTurn)
    if (turns.length > 0) bumpRevision(db)
    return turns
  })
}

export function cancelOrphanOptionalTurns(db: LocalDb, now: number): WorkspaceTurnRecord[] {
  return db.transactionSync(() => {
    const turns = queries.cancelOptionalTurnsWithoutPrimary
      .runSync(db.sql, { settledAt: now })
      .map(parseTurn)
    if (turns.length > 0) bumpRevision(db)
    return turns
  })
}

function latestPrimaryTurn(db: LocalDb, messageId: string): WorkspaceTurnRecord | undefined {
  return turnsByMessage(db, messageId)
    .filter((turn) => !turn.optional && turn.slot === 0)
    .toSorted((left, right) => right.attempt - left.attempt || right.createdAt - left.createdAt)[0]
}

export function cancelWorkspaceRoute(db: LocalDb, messageId: string, now: number): boolean {
  return queries.cancelWorkspaceRoute.runSync(db.sql, { messageId, now }) !== null
}

export function planWorkspaceRoute(
  db: LocalDb,
  input: {
    messageId: string
    primaryAgentId: string
    optionalAgentId?: string
    /** Members who each have to answer as well, unlike an optional contributor. */
    alongsideAgentIds?: readonly string[]
    createdAt: number
  },
): WorkspaceTurnRecord[] {
  return db.transactionSync(() => {
    const route = workspaceRoute(db, input.messageId)
    if (route === undefined || (route.state !== 'selecting' && route.state !== 'planning'))
      return []
    const state = workspaceSnapshot(db)
    if (state.status !== 'active') return []
    const message = workspaceMessageById(db, input.messageId)
    if (message === undefined) return []
    const planned = [
      { agentId: input.primaryAgentId, optional: 0, slot: 0 },
      ...(input.alongsideAgentIds ?? []).map((agentId, index) => ({
        agentId,
        optional: 0,
        slot: index + 1,
      })),
      ...(input.optionalAgentId !== undefined && input.optionalAgentId !== input.primaryAgentId
        ? [{ agentId: input.optionalAgentId, optional: 1, slot: 1 }]
        : []),
    ]
    const latestOperatorSeq = queries.latestOperatorWorkspaceSeq.runSync(db.sql)?.seq ?? message.seq
    const turns: WorkspaceTurnRecord[] = []
    let primaryInserted = false
    for (const candidate of planned) {
      if (!state.memberIds.includes(candidate.agentId)) continue
      if (state.participations[candidate.agentId] === 'mentioned') continue
      if (route.generations[candidate.agentId] !== state.memberGenerations[candidate.agentId])
        continue
      if (candidate.optional === 1 && latestOperatorSeq > message.seq) continue
      const turnRow = queries.insertWorkspaceTurn.runSync(db.sql, {
        turnId: uuidv7(input.createdAt + candidate.slot),
        messageId: input.messageId,
        agentId: candidate.agentId,
        state: 'pending',
        attempt: 1,
        createdAt: input.createdAt,
        retryOfTurnId: null,
        roundId: input.messageId,
        slot: candidate.slot,
        memberGeneration: state.memberGenerations[candidate.agentId] ?? 1,
        optional: candidate.optional,
      })
      if (turnRow === null) throw new Error('workspace_turn_insert_failed')
      if (candidate.optional === 0) primaryInserted = true
      turns.push(parseTurn(turnRow))
    }
    if (!primaryInserted) {
      queries.cancelWorkspaceRoute.runSync(db.sql, {
        messageId: input.messageId,
        now: input.createdAt,
      })
      bumpRevision(db)
      return []
    }
    queries.planWorkspaceRoute.runSync(db.sql, {
      messageId: input.messageId,
      selectedJson: JSON.stringify({
        primaryAgentId: input.primaryAgentId,
        ...(input.optionalAgentId === undefined ? {} : { optionalAgentId: input.optionalAgentId }),
        ...(input.alongsideAgentIds === undefined
          ? {}
          : { alongsideAgentIds: input.alongsideAgentIds }),
      }),
      now: input.createdAt,
    })
    bumpRevision(db)
    return turns
  })
}

export function declineWorkspaceTurn(
  db: LocalDb,
  turnId: string,
  now: number,
): WorkspaceTurnRecord | undefined {
  const row = queries.declineWorkspaceTurn.runSync(db.sql, { turnId, settledAt: now })
  if (row === null) return undefined
  bumpRevision(db)
  return parseTurn(row)
}

export function readWorkspaceExtractionEntries(
  db: LocalDb,
  request: { after: number; limit: number; throughEntry?: number },
): WorkspaceExtractionPage {
  const state = workspaceState(db)
  if (state === undefined) return { entries: [], through: request.after, end: true }
  const limit = Math.min(Math.max(1, request.limit), 200)
  const through = Math.min(request.throughEntry ?? state.lastMessageSeq, state.lastMessageSeq)
  const rows = queries.listWorkspaceMessagesAfter.runSync(db.sql, {
    afterSeq: request.after,
    throughSeq: through,
    limit,
  })
  const entries = rows.map((row) => {
    const message = parseMessage(row)
    const mentions = message.mentions
    const actorKind = message.actorKind === 'agent' ? ('agent' as const) : ('operator' as const)
    const meta: string[] = [
      actorKind === 'agent' ? `agent=${message.actorAgentId ?? ''}` : 'operator',
    ]
    if (mentions.length > 0) meta.push(`mentions=${mentions.join(',')}`)
    if (message.everyone) meta.push('everyone')
    if (message.replyToMessageId !== null) meta.push(`replyTo=${message.replyToMessageId}`)
    return {
      id: message.seq,
      role: actorKind === 'agent' ? ('peer' as const) : ('user' as const),
      text: `[${meta.join(' ')}] ${message.content}`,
      source: {
        actorKind,
        actorAgentId: message.actorAgentId,
        mentions,
        everyone: message.everyone,
        replyToMessageId: message.replyToMessageId,
      },
    }
  })
  const lastSeq = rows.at(-1)?.seq ?? request.after
  const end = rows.length < limit || lastSeq >= through
  return { entries, through: end ? Math.max(request.after, through) : lastSeq, end }
}

export function markWorkspaceExtractionPending(
  db: LocalDb,
  workspaceId: string,
  through: number,
  flushAfter: number,
): { pendingThrough: number; enqueuedThrough: number; flushAfter: number } {
  const row = queries.markWorkspaceExtractionPending.runSync(db.sql, {
    workspaceId,
    through,
    flushAfter,
  })
  if (row === null) throw new Error('workspace_extraction_mark_failed')
  return row
}

export function extendWorkspaceExtractionPending(
  db: LocalDb,
  workspaceId: string,
  through: number,
): { pendingThrough: number; enqueuedThrough: number; flushAfter: number } | undefined {
  return (
    queries.extendWorkspaceExtractionPending.runSync(db.sql, { workspaceId, through }) ?? undefined
  )
}

export function workspaceExtractionState(
  db: LocalDb,
  workspaceId: string,
): { pendingThrough: number; enqueuedThrough: number; flushAfter: number } {
  return (
    queries.getWorkspaceExtraction.runSync(db.sql, { workspaceId }) ?? {
      pendingThrough: 0,
      enqueuedThrough: 0,
      flushAfter: 0,
    }
  )
}

export function rewindWorkspaceExtraction(db: LocalDb, workspaceId: string): void {
  queries.rewindWorkspaceExtraction.runSync(db.sql, { workspaceId })
}

export function setWorkspaceExtractionEnqueued(
  db: LocalDb,
  workspaceId: string,
  through: number,
): void {
  queries.setWorkspaceExtractionEnqueued.runSync(db.sql, { workspaceId, through })
}

export function workspaceEvidenceMeta(
  db: LocalDb,
  request: { from: number; to: number },
): WorkspaceEvidenceSource | undefined {
  const rows = queries.listWorkspaceMessageMeta.runSync(db.sql, {
    fromSeq: request.from,
    toSeq: request.to,
  })
  if (rows.length !== 1) return undefined
  const row = rows[0]
  if (row === undefined || row.actorKind !== 'operator') return undefined
  let mentions: string[] = []
  try {
    const parsed: unknown = JSON.parse(row.mentionsJson)
    if (Array.isArray(parsed))
      mentions = parsed.filter((item): item is string => typeof item === 'string')
  } catch {
    return undefined
  }
  return {
    seq: row.seq,
    messageId: row.messageId,
    content: row.content,
    actorKind: 'operator',
    actorAgentId: row.actorAgentId,
    mentions,
    everyone: row.everyone !== 0,
    replyToMessageId: row.replyToMessageId,
    createdAt: row.createdAt,
  }
}

export function readWorkspaceEvidenceQuote(
  db: LocalDb,
  request: { from: number; to: number; messageId: string },
): WorkspaceEvidenceQuote | undefined {
  const meta = workspaceEvidenceMeta(db, request)
  if (meta === undefined || meta.messageId !== request.messageId) return undefined
  const row = queries.getWorkspaceMessageById.runSync(db.sql, { messageId: request.messageId })
  if (row === null) return undefined
  const message = parseMessage(row)
  if (message.seq < request.from || message.seq > request.to) return undefined
  return { seq: message.seq, messageId: message.messageId, content: message.content }
}

export function workspacePrimaryMessageId(db: LocalDb, messageId: string): string | undefined {
  const turns = queries.listWorkspaceTurnsByMessage.runSync(db.sql, { messageId }).map(parseTurn)
  return (
    turns.find(
      (turn) =>
        !turn.optional &&
        turn.slot === 0 &&
        turn.state === 'completed' &&
        turn.resultMessageId !== null,
    )?.resultMessageId ?? undefined
  )
}

export function upsertWorkspaceWorkLink(db: LocalDb, link: WorkspaceWorkLink): boolean {
  const row = queries.upsertWorkspaceWorkLink.runSync(db.sql, {
    workId: link.workId,
    workspaceId: link.workspaceId,
    assigneeAgentId: link.assigneeAgentId,
    memberGeneration: link.memberGeneration,
    title: link.title,
    status: link.status,
    revision: link.revision,
    updatedAt: link.updatedAt,
  })
  return row !== null
}

export function listWorkspaceWorkLinks(db: LocalDb, workspaceId: string): WorkspaceWorkLink[] {
  return queries.listWorkspaceWorkLinks.runSync(db.sql, { workspaceId })
}
