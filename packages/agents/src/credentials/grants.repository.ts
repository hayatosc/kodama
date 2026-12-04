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
 * Statements to put first and last in a batch that relies on `holderId` holding a grant of every
 * credential `settings` selects: the first fail the whole batch with a constraint error when, at
 * commit time, one of those grants is gone.
 */
export function heldGrantFences(
  db: ManagementDb,
  holderId: string,
  settings: AgentSettings,
): { open: D1PreparedStatement[]; close: D1PreparedStatement[] } {
  return grantFences(db, holderId, settings, false)
}

/**
 * Like {@link heldGrantFences}, and also failing the batch when one of those credentials is no
 * longer active at commit time. A revocation leaves its grants behind, so only a batch that passes
 * credentials on to a new holder needs this; cleanup of references to a revoked key must not.
 */
export function heldActiveGrantFences(
  db: ManagementDb,
  holderId: string,
  settings: AgentSettings,
): { open: D1PreparedStatement[]; close: D1PreparedStatement[] } {
  return grantFences(db, holderId, settings, true)
}

function grantFences(
  db: ManagementDb,
  holderId: string,
  settings: AgentSettings,
  active: boolean,
): { open: D1PreparedStatement[]; close: D1PreparedStatement[] } {
  const fences = Object.values(settings.credentials?.primary ?? {}).map((credentialId) => ({
    operationId: crypto.randomUUID(),
    credentialId,
    agentId: holderId,
  }))
  return {
    open: fences.map((params) =>
      active
        ? prepareQuery(db, queries.insertActiveGrantWriteFence, params)
        : prepareQuery(db, queries.insertGrantWriteFence, params),
    ),
    close: fences.map(({ operationId }) =>
      prepareQuery(db, queries.deleteGrantWriteFence, { operationId }),
    ),
  }
}

/**
 * Prepare a fence that fails its batch unless `agentId` holds a grant of `credentialId` and that
 * credential is still active, and the statement that closes it.
 */
export function activeGrantFence(
  db: ManagementDb,
  credentialId: string,
  agentId: string,
): [open: D1PreparedStatement, close: D1PreparedStatement] {
  const operationId = crypto.randomUUID()
  return [
    prepareQuery(db, queries.insertActiveGrantWriteFence, { operationId, credentialId, agentId }),
    prepareQuery(db, queries.deleteGrantWriteFence, { operationId }),
  ]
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
 * consistency runs still counts as use. The batch also fails as a whole when a referenced grant
 * is gone at commit time ({@link heldGrantFences}), so a grant removed after the references were
 * validated cannot leave a version that selects a credential the agent may not use. Grants the
 * same batch inserts must come before these statements.
 */
export function referenceStatements(
  db: ManagementDb,
  agentId: string,
  settings: AgentSettings,
): D1PreparedStatement[] {
  const rows = Object.entries(settings.credentials?.primary ?? {}).map(
    ([provider, credentialId]) => ({ agentId, provider, credentialId }),
  )
  const fences = heldGrantFences(db, agentId, settings)
  return [
    ...fences.open,
    prepareQuery(db, queries.deleteAgentCredentialRefs, { agentId }),
    ...rows.map((row) => prepareQuery(db, queries.insertAgentCredentialRef, row)),
    ...rows.map((row) => markGrantReferencedStatement(db, row)),
    ...fences.close,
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
