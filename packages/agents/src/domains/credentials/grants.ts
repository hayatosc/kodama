import type { ManagementDb } from '../registry/db.ts'
import { prepareQuery } from '../../shared/reylo.ts'
import { queries } from './queries/index.ts'

export function insertCredentialGrantIgnoreStatement(
  db: ManagementDb,
  credentialId: string,
  agentId: string,
): D1PreparedStatement {
  return prepareQuery(db, queries.insertCredentialGrantIgnore, { credentialId, agentId })
}

export function deleteCredentialGrantStatement(
  db: ManagementDb,
  credentialId: string,
  agentId: string,
): D1PreparedStatement {
  return prepareQuery(db, queries.deleteCredentialGrant, { credentialId, agentId })
}
