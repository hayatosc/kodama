import { uuidv7 } from '../../../shared/uuid.ts'
import type { WorkspaceMessageRecord, WorkspaceSendState, WorkspaceTurnRecord } from '../types.ts'
import type { LocalDb } from '../../object-storage/db.ts'
import { queries } from '../../object-storage/queries/index.ts'
import {
  parseMessage,
  parseTurn,
  turnsByMessage,
  workspaceMessageById,
  workspaceMessageByRequest,
  workspaceRoute,
} from './rows.ts'
import { assertActive, bumpRevision, hasMembers, workspaceSnapshot } from './state.ts'
import { markWorkspaceExtractionPending } from './extraction-queue.ts'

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
