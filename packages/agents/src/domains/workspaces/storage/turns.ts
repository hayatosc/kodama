import type { WorkspaceMessageRecord, WorkspaceTurnRecord } from '../types.ts'
import type { LocalDb } from '../../object-storage/db.ts'
import { queries } from '../../object-storage/queries/index.ts'
import {
  latestPrimaryTurn,
  parseMessage,
  parseTurn,
  workspaceMessageByRequest,
  workspaceTurnById,
} from './rows.ts'
import { bumpRevision, workspaceSnapshot, workspaceState } from './state.ts'
import { extendWorkspaceExtractionPending } from './extraction-queue.ts'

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
