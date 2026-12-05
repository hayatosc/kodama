/**
 * Data-access repository of the daily consistency run in management D1: the bounded reads of
 * each check and each check's cursor.
 *
 * @see docs/agents.md — Consistency check
 *
 * @module
 */
import { parseNullableEnum } from '../lib/reylo.ts'
import { PURGE_STATES } from './db.ts'
import type { ManagementDb } from './db.ts'
import { queries } from './queries/index.ts'

/** One page of a check, after `cursor`. */
interface Page {
  cursor: string
  limit: number
}

/** Agents whose model provider's credential needs signing in again. */
export async function listReauthAgents(db: ManagementDb, page: Page) {
  return queries.listConsistencyCredentialStatus.run(db, page)
}

/** Agents whose model provider has no credential. */
export async function listUncoveredAgents(db: ManagementDb, page: Page) {
  return queries.listConsistencyCoverage.run(db, page)
}

/** Deleting agents whose grace period ended before `before`. */
export async function listStuckPurges(db: ManagementDb, page: Page & { before: number }) {
  const rows = await queries.listConsistencyStuckPurges.run(db, page)
  return rows.map((row) => ({
    ...row,
    purgeState: parseNullableEnum(PURGE_STATES, row.purgeState, 'purge state'),
  }))
}

/** Agents behind a desired version written before `before`. */
export async function listVersionDrift(db: ManagementDb, page: Page & { before: number }) {
  return queries.listConsistencyDrift.run(db, page)
}

/** The registry states of `agentIds`; IDs the registry does not know are left out. */
export async function listAgentStatuses(db: ManagementDb, agentIds: readonly string[]) {
  return queries.listAgentStatuses.run(db, { idsJson: JSON.stringify(agentIds) })
}

/** Where each check continues, by check name. */
export async function readConsistencyCursors(db: ManagementDb): Promise<Map<string, string>> {
  const rows = await queries.listConsistencyCursors.run(db)
  return new Map(rows.map((row) => [row.checkName, row.cursor]))
}

/**
 * Move one check's cursor from `expected`, the cursor this run read, to `next`; `undefined` means
 * none, which starts the check over. A cursor another run moved since is left as it is.
 */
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
