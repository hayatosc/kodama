import type { MemoryDb } from '../../domains/memory/store/db.ts'
import { queries } from '../queries/index.ts'

export function insertTestLegacyRecord(
  db: MemoryDb,
  params: { id: string; scope: string; agentId: string; searchVersion: number; updatedAt: number },
) {
  return queries.insertTestLegacyRecord.run(db, params)
}

export async function countAgentSkills(db: MemoryDb, agentId: string): Promise<number> {
  return (await queries.countAgentSkills.run(db, { agentId }))?.count ?? 0
}

export function deleteMemoryLedgerByRun(db: MemoryDb, params: { runId: string }) {
  return queries.deleteMemoryLedgerByRun.run(db, params)
}

export function insertTestSkills(db: MemoryDb, params: { agentId: string; count: number }) {
  return queries.insertTestSkills.run(db, params)
}

export function listActiveRecordsByScope(db: MemoryDb, params: { scope: string }) {
  return queries.listActiveRecordsByScope.run(db, params)
}

export function listAllRevisionClaims(db: MemoryDb) {
  return queries.listAllRevisionClaims.run(db)
}

export function listArchiveSegmentsByAgent(db: MemoryDb, params: { agentId: string }) {
  return queries.listArchiveSegmentsByAgent.run(db, params)
}

export function listMemoryLedgerByAction(db: MemoryDb, params: { action: string }) {
  return queries.listMemoryLedgerByAction.run(db, params)
}

export function listMemoryLedgerByOp(db: MemoryDb, params: { opId: string }) {
  return queries.listMemoryLedgerByOp.run(db, params)
}

export function listMemoryLedgerOrphanRecords(db: MemoryDb) {
  return queries.listMemoryLedgerOrphanRecords.run(db)
}

export function listMemoryLedgerByRun(db: MemoryDb, params: { runId: string }) {
  return queries.listMemoryLedgerByRun.run(db, params)
}

export function listMemoryOpsByIds(db: MemoryDb, params: { opIdsJson: string }) {
  return queries.listMemoryOpsByIds.run(db, params)
}

export function listMemoryRecordsByContent(db: MemoryDb, params: { content: string }) {
  return queries.listMemoryRecordsByContent.run(db, params)
}

export function listMemoryRecordsByScopeUseCount(
  db: MemoryDb,
  params: { scope: string; useCount: number },
) {
  return queries.listMemoryRecordsByScopeUseCount.run(db, params)
}

export function listMemoryTermsByRecord(db: MemoryDb, params: { recordId: string }) {
  return queries.listMemoryTermsByRecord.run(db, params)
}

export function updateMemoryRecordStatus(db: MemoryDb, params: { status: string; id: string }) {
  return queries.updateMemoryRecordStatus.run(db, params)
}

export function updateSkillLastUsedAt(
  db: MemoryDb,
  params: { lastUsedAt?: number | null; agentId: string; name: string },
) {
  return queries.updateSkillLastUsedAt.run(db, params)
}

export function insertTestLedgerRows(
  db: MemoryDb,
  params: { target: 'record' | 'skill' | 'task'; targetId: string; count: number },
) {
  return queries.insertTestLedgerRows.run(db, params)
}

export function insertTestRevisionClaims(
  db: MemoryDb,
  params: { target: 'record' | 'checkpoint' | 'skill' | 'task'; targetId: string; count: number },
) {
  return queries.insertTestRevisionClaims.run(db, params)
}

export async function countLedgerRows(db: MemoryDb, targetId: string): Promise<number> {
  return (await queries.countLedgerRows.run(db, { targetId }))?.count ?? 0
}

export async function countRevisionClaims(db: MemoryDb, targetId: string): Promise<number> {
  return (await queries.countRevisionClaims.run(db, { targetId }))?.count ?? 0
}
