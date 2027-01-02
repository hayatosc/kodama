import { parseNullableEnum } from '../../shared/reylo.ts'
import { PURGE_STATES } from './db.ts'
import type { ManagementDb } from './db.ts'
import { queries } from './queries/index.ts'

interface Page {
  cursor: string
  limit: number
}

export async function listReauthAgents(db: ManagementDb, page: Page) {
  return queries.listConsistencyCredentialStatus.run(db, page)
}

export async function listUncoveredAgents(db: ManagementDb, page: Page) {
  return queries.listConsistencyCoverage.run(db, page)
}

export async function listStuckPurges(db: ManagementDb, page: Page & { before: number }) {
  const rows = await queries.listConsistencyStuckPurges.run(db, page)
  return rows.map((row) => ({
    ...row,
    purgeState: parseNullableEnum(PURGE_STATES, row.purgeState, 'purge state'),
  }))
}

export async function listVersionDrift(db: ManagementDb, page: Page & { before: number }) {
  return queries.listConsistencyDrift.run(db, page)
}

export async function listAgentStatuses(db: ManagementDb, agentIds: readonly string[]) {
  return queries.listAgentStatuses.run(db, { idsJson: JSON.stringify(agentIds) })
}

export async function readConsistencyCursors(db: ManagementDb): Promise<Map<string, string>> {
  const rows = await queries.listConsistencyCursors.run(db)
  return new Map(rows.map((row) => [row.checkName, row.cursor]))
}

export async function moveConsistencyCursor(
  db: ManagementDb,
  checkName: string,
  expected: string | undefined,
  next: string | undefined,
): Promise<void> {
  if (expected === next) return
  if (expected === undefined) {
    if (next !== undefined)
      await queries.insertConsistencyCursor.run(db, { checkName, cursor: next })
    return
  }
  if (next === undefined) await queries.deleteConsistencyCursor.run(db, { checkName, expected })
  else await queries.updateConsistencyCursor.run(db, { checkName, cursor: next, expected })
}
