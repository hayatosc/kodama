import { uuidv7 } from '../../../shared/uuid.ts'
import type { WorkspaceTurnRecord } from '../types.ts'
import type { LocalDb } from '../../object-storage/db.ts'
import { queries } from '../../object-storage/queries/index.ts'
import { parseTurn, workspaceMessageById, workspaceRoute } from './rows.ts'
import { bumpRevision, workspaceSnapshot } from './state.ts'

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

export function cancelWorkspaceRoute(db: LocalDb, messageId: string, now: number): boolean {
  return queries.cancelWorkspaceRoute.runSync(db.sql, { messageId, now }) !== null
}

export function planWorkspaceRoute(
  db: LocalDb,
  input: {
    messageId: string
    primaryAgentId: string
    optionalAgentId?: string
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
