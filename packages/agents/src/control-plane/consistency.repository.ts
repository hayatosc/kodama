/**
 * Data-access repository of the daily consistency run in management D1: the bounded reads of
 * each check, the grant bookkeeping, and the run's cursor and report.
 *
 * @see docs/agents.md — Consistency check
 *
 * @module
 */
import { prepareQuery } from '../lib/reylo.ts'
import type { ManagementDb } from './db.ts'
import { queries } from './queries/index.ts'

/** One page of a check, after `cursor`. */
interface Page {
  cursor: string
  limit: number
}

/** Current versions' references to revoked or re-authentication-pending credentials. */
export async function listBadCredentialRefs(db: ManagementDb, page: Page) {
  return queries.listConsistencyCredentialStatus.run(db, page)
}

/** Agents whose current version's model provider has no credential reference. */
export async function listUncoveredAgents(db: ManagementDb, page: Page) {
  return queries.listConsistencyCoverage.run(db, page)
}

/** Credential grants, with whether any current reference or MCP assignment uses them. */
export async function listGrantUse(db: ManagementDb, page: Page) {
  return queries.listConsistencyGrants.run(db, page)
}

/** Prepare marking a grant unreferenced since `since`, unless it is marked already. */
export function markGrantUnreferencedStatement(
  db: ManagementDb,
  params: { credentialId: string; agentId: string; since: number },
): D1PreparedStatement {
  return prepareQuery(db, queries.updateGrantUnreferenced, params)
}

/** Prepare clearing a grant's unreferenced mark. */
export function markGrantReferencedStatement(
  db: ManagementDb,
  params: { credentialId: string; agentId: string },
): D1PreparedStatement {
  return prepareQuery(db, queries.updateGrantReferenced, params)
}

/**
 * Prepare removing a grant unreferenced since `before` or earlier, with its audit row first.
 * Both check again that nothing references the grant, so an assignment made after the read keeps
 * it. Run them in this order in one batch; the second statement's changes tell whether it was
 * removed.
 */
export function expireGrantStatements(
  db: ManagementDb,
  params: {
    credentialId: string
    agentId: string
    before: number
    opId: string
    at: number
    detailJson: string
  },
): [audit: D1PreparedStatement, remove: D1PreparedStatement] {
  const grant = {
    credentialId: params.credentialId,
    agentId: params.agentId,
    before: params.before,
  }
  return [
    prepareQuery(db, queries.insertGrantExpireAudit, {
      ...grant,
      opId: params.opId,
      at: params.at,
      detailJson: params.detailJson,
    }),
    prepareQuery(db, queries.deleteExpiredGrant, grant),
  ]
}

/** Deleting agents whose grace period ended before `before`. */
export async function listStuckPurges(db: ManagementDb, page: Page & { before: number }) {
  return queries.listConsistencyStuckPurges.run(db, page)
}

/** Agents behind a desired version written before `before`. */
export async function listVersionDrift(db: ManagementDb, page: Page & { before: number }) {
  return queries.listConsistencyDrift.run(db, page)
}

/** The registry states of `agentIds`; IDs the registry does not know are left out. */
export async function listAgentStatuses(db: ManagementDb, agentIds: readonly string[]) {
  return queries.listAgentStatuses.run(db, { idsJson: JSON.stringify(agentIds) })
}
