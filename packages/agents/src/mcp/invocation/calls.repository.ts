import type { LocalDb } from '../../agent/local-db/local.ts'
import { queries } from './queries/index.ts'

export function findPiTaskById(db: LocalDb, id: number) {
  return queries.getPiTaskById.runSync(db.sql, { id }) ?? undefined
}

export function listAllMcpCalls(db: LocalDb) {
  return queries.listAllMcpCalls.runSync(db.sql)
}

export function findLatestMcpCallRunId(db: LocalDb, toolId: string): string | undefined {
  return queries.getLatestMcpCallRunId.runSync(db.sql, { toolId })?.runId ?? undefined
}

export function listMcpCallsByRunAndTool(db: LocalDb, runId: string, toolId: string) {
  return queries.listMcpCallsByRunAndTool.runSync(db.sql, { runId, toolId })
}

export function insertMcpCall(
  db: LocalDb,
  params: { callId: string; runId: string; toolId: string; createdAt: number },
): void {
  queries.insertMcpCall.runSync(db.sql, params)
}

export function finishMcpCallRow(
  db: LocalDb,
  params: { callId: string; state: string; failure: string | null; completedAt: number },
): void {
  queries.updateFinishMcpCall.runSync(db.sql, params)
}

export function listAgedMcpCalls(db: LocalDb, before: number) {
  return queries.listAgedMcpCalls.runSync(db.sql, { before })
}

export function deleteMcpCall(db: LocalDb, callId: string): void {
  queries.deleteMcpCall.runSync(db.sql, { callId })
}
