/**
 * Checks which credentials a new agent starts with.
 *
 * @module
 */

import { describe, expect, it } from 'vite-plus/test'
import { defaultCredentials } from './credentials.js'
import type { CredentialMetadata } from '@kodama/agents/protocol'

function credential(change: Partial<CredentialMetadata>): CredentialMetadata {
  return {
    credentialId: 'c',
    kind: 'api_key',
    provider: 'openai',
    status: 'active',
    revision: 1,
    fingerprint: 'f',
    last4: '1234',
    createdAt: 0,
    lastUsedAt: null,
    expiresAt: null,
    lastRefreshedAt: null,
    refreshFailures: 0,
    lastRefreshFailureAt: null,
    lastRefreshFailureCategory: null,
    ...change,
  }
}

describe('defaultCredentials', () => {
  it('picks the newest active credential per provider', () => {
    expect(
      defaultCredentials([
        credential({ credentialId: 'old', createdAt: 1 }),
        credential({ credentialId: 'new', createdAt: 2 }),
        credential({ credentialId: 'revoked', createdAt: 3, status: 'revoked' }),
        credential({ credentialId: 'x', provider: 'xai' }),
        credential({ credentialId: 'c', provider: 'constructor' }),
      ]),
    ).toEqual({ openai: 'new', xai: 'x', constructor: 'c' })
  })
})
