/**
 * Which registered credentials a new agent starts with.
 *
 * @module
 */

import type { CredentialMetadata } from '@kodama/agents/protocol'

/** The newest active credential of each provider, for a new agent's default selection. */
export function defaultCredentials(
  credentials: readonly CredentialMetadata[],
): Record<string, string> {
  // A Map, because a provider is free text and a plain object would read names like `constructor`.
  const chosen = new Map<string, CredentialMetadata>()
  for (const credential of credentials) {
    if (credential.status !== 'active') continue
    const current = chosen.get(credential.provider)
    if (!current || credential.createdAt > current.createdAt)
      chosen.set(credential.provider, credential)
  }
  return Object.fromEntries(
    [...chosen].map(([provider, credential]) => [provider, credential.credentialId]),
  )
}
