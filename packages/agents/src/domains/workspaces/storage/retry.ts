import { stableArgsJson } from '../../../shared/stable-args-json.ts'
import { uuidv7 } from '../../../shared/uuid.ts'
import type {
  RetryWorkspaceTurnInput,
  WorkspaceMessageRecord,
  WorkspaceState,
  WorkspaceTurnRecord,
} from '../types.ts'
import type { LocalDb } from '../../object-storage/db.ts'
import { queries } from '../../object-storage/queries/index.ts'
import {
  latestPrimaryTurn,
  latestTurnForAgent,
  parseTurn,
  workspaceMessageById,
  workspaceTurnById,
} from './rows.ts'
import { assertActive, bumpRevision, workspaceSnapshot } from './state.ts'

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
