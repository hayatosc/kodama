import type { ManagementDb } from '../control-plane/db.ts'
import { findProviderCredential } from './vault.repository.ts'

export async function requireProviderCredential(db: ManagementDb, provider: string) {
  const row = await findProviderCredential(db, provider)
  if (row?.status !== 'active')
    throw new TypeError(`credential_unavailable: no credential for ${provider}`)
}
