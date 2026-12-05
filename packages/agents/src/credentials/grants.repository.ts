/**
 * Data-access repository for credential grants and agent credential reference indexes.
 *
 * @module
 */
import { markGrantReferencedStatement } from '../control-plane/consistency.repository.ts'
import type { ManagementDb } from '../control-plane/db.ts'
import { prepareQuery } from '../lib/reylo.ts'
import type { AgentSettings } from '../protocol.ts'
import { queries } from './queries/index.ts'
import { parseCredentialRow } from './vault.repository.ts'
import type { CredentialRow } from './vault.repository.ts'

/** Check whether `agentId` holds a grant for `credentialId`. */
export async function findCredentialGrant(db: ManagementDb, credentialId: string, agentId: string) {
  return (await queries.getCredentialGrant.run(db, { credentialId, agentId })) ?? undefined
}

/** Fetch the active granted credential row for `agentId` and `provider`, if present. */
export async function findGrantedCredential(
  db: ManagementDb,
  params: { agentId: string; credentialId: string; provider: string },
): Promise<CredentialRow | undefined> {
  const row = await queries.getGrantedCredential.run(db, params)
  return row === null ? undefined : parseCredentialRow(row)
}

/** List all grant rows pointing to `credentialId`. */
export async function listCredentialGrantsByCredential(db: ManagementDb, credentialId: string) {
  return queries.listCredentialGrantsByCredential.run(db, { credentialId })
}

/** List all references to `credentialId` across current agent configs. */
export async function listCredentialReferences(db: ManagementDb, credentialId: string) {
  return queries.listCredentialReferences.run(db, { credentialId })
}

/** List Durable Object names of agents referencing `credentialId`. */
export async function listCredentialRefObjects(db: ManagementDb, credentialId: string) {
  return queries.listCredentialRefObjects.run(db, { credentialId })
}

/** Prepare a statement inserting a single credential grant. */
export function insertCredentialGrantStatement(
  db: ManagementDb,
  credentialId: string,
  agentId: string,
): D1PreparedStatement {
  return prepareQuery(db, queries.insertCredentialGrant, { credentialId, agentId })
}

/** Prepare an idempotent grant insert ignoring existing grants. */
export function insertCredentialGrantIgnoreStatement(
  db: ManagementDb,
  credentialId: string,
  agentId: string,
): D1PreparedStatement {
  return prepareQuery(db, queries.insertCredentialGrantIgnore, { credentialId, agentId })
}

/** Prepare a statement removing a credential grant from an agent. */
export function deleteCredentialGrantStatement(
  db: ManagementDb,
  credentialId: string,
  agentId: string,
): D1PreparedStatement {
  return prepareQuery(db, queries.deleteCredentialGrant, { credentialId, agentId })
}

/** Prepare initial grant statements for an authorized agent creation batch. */
export function initialGrantStatements(
  db: ManagementDb,
  agentId: string,
  settings: AgentSettings,
): D1PreparedStatement[] {
  return [...new Set(Object.values(settings.credentials?.primary ?? {}))].map((credentialId) =>
    insertCredentialGrantIgnoreStatement(db, credentialId, agentId),
  )
}

/** Prepare a statement inserting one agent credential reference index row. */
export function insertAgentCredentialRefStatement(
  db: ManagementDb,
  params: { agentId: string; provider: string; credentialId: string },
): D1PreparedStatement {
  return prepareQuery(db, queries.insertAgentCredentialRef, params)
}

/**
 * Prepare a fence that fails its batch unless the agent is still at `version`, and the statement
 * that closes it, for a change decided from that version's settings that writes no version itself.
 */
export function versionWriteFence(
  db: ManagementDb,
  agentId: string,
  version: number,
): [open: D1PreparedStatement, close: D1PreparedStatement] {
  const operationId = crypto.randomUUID()
  return [
    prepareQuery(db, queries.insertVersionWriteFence, { operationId, agentId, version }),
    prepareQuery(db, queries.deleteGrantWriteFence, { operationId }),
  ]
}

/**
 * Prepare statements replacing an agent's credential reference reverse index. Each reference
 * clears its grant's unused marker in the same batch, so a reference made and dropped between two
 * consistency runs still counts as use. Each also opens a fence that fails the whole batch when
 * its grant is gone at commit time, so a grant removed after the references were validated cannot
 * leave a version that selects a credential the agent may not use. Grants the same batch inserts
 * must come before these statements.
 */
export function referenceStatements(
  db: ManagementDb,
  agentId: string,
  settings: AgentSettings,
): D1PreparedStatement[] {
  const rows = Object.entries(settings.credentials?.primary ?? {}).map(
    ([provider, credentialId]) => ({ agentId, provider, credentialId }),
  )
  const fences = rows.map((row) => ({
    operationId: crypto.randomUUID(),
    credentialId: row.credentialId,
    agentId,
  }))
  return [
    ...fences.map((fence) => prepareQuery(db, queries.insertGrantWriteFence, fence)),
    prepareQuery(db, queries.deleteAgentCredentialRefs, { agentId }),
    ...rows.map((row) => prepareQuery(db, queries.insertAgentCredentialRef, row)),
    ...rows.map((row) => markGrantReferencedStatement(db, row)),
    ...fences.map(({ operationId }) =>
      prepareQuery(db, queries.deleteGrantWriteFence, { operationId }),
    ),
  ]
}

/**
 * The agents an operator reviewed before revoking: those selecting the credential, those granted
 * it, and the granted agents warned about because they may still run an unapplied older version.
 */
export interface ReviewedCoverage {
  references: readonly string[]
  grants: readonly string[]
  pending: readonly string[]
}

/**
 * Statements to put first and last in a revocation batch: the first fails the whole batch with a
 * constraint error when, at commit time, an agent outside `reviewed.references` references
 * `credentialId`, one outside `reviewed.grants` holds a grant of it, or a granted one outside
 * `reviewed.references` and `reviewed.pending` has not applied its newest version.
 */
export function revokeCoverageFence(
  db: ManagementDb,
  credentialId: string,
  reviewed: ReviewedCoverage,
): readonly [open: D1PreparedStatement, close: D1PreparedStatement] {
  const operationId = crypto.randomUUID()
  return [
    prepareQuery(db, queries.insertRevokeCoverageFence, {
      operationId,
      credentialId,
      referencesJson: JSON.stringify(reviewed.references),
      grantsJson: JSON.stringify(reviewed.grants),
      pendingJson: JSON.stringify(reviewed.pending),
    }),
    prepareQuery(db, queries.deleteRevokeCoverageFence, { operationId }),
  ] as const
}
