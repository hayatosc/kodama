import type { ManagementDb } from '../registry/db.ts'
import { findProviderCredential } from './vault-db.ts'

export async function requireProviderCredential(db: ManagementDb, provider: string) {
  const row = await findProviderCredential(db, provider)
  if (row?.status !== 'active')
    throw new TypeError(`credential_unavailable: no credential for ${provider}`)
}
