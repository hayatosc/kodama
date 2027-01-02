import type { StopWorkspaceInput, WorkspaceStopState, WorkspaceTurnRecord } from '../types.ts'
import type { LocalDb } from '../../object-storage/db.ts'
import { queries } from '../../object-storage/queries/index.ts'
import { parseTurn, workspaceTurnById } from './rows.ts'
import { bumpRevision } from './state.ts'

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
