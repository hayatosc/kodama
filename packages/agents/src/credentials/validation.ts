/** Checks that an agent's model provider has a credential before a configuration write. @module */
import type { ManagementDb } from '../control-plane/db.ts'
import { findProviderCredential } from './vault.repository.ts'

/**
 * An agent starts on, or moves to, a provider only while that provider has a usable credential.
 *
 * @throws {@link TypeError} When the provider has no active credential.
 */
export async function requireProviderCredential(db: ManagementDb, provider: string) {
  const row = await findProviderCredential(db, provider)
  if (row?.status !== 'active')
    throw new TypeError(`credential_unavailable: no credential for ${provider}`)
}
