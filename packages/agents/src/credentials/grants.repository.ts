/**
 * Data-access repository for credential grants, which let an agent use an MCP server's
 * credential. Model provider credentials take no grants: every agent using a provider shares it.
 *
 * @module
 */
import type { ManagementDb } from '../control-plane/db.ts'
import { prepareQuery } from '../lib/reylo.ts'
import { queries } from './queries/index.ts'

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
