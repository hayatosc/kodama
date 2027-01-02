import { at, DAY, H } from './common.js'
import type { CredentialMetadata } from '@kodama/agents/protocol'

export const credentialIds = {
  openai: '019abf00-0000-7000-8000-0000000000c1',
  anthropic: '019abf00-0000-7000-8000-0000000000c2',
  xai: '019abf00-0000-7000-8000-0000000000c4',
  replaced: '019abf00-0000-7000-8000-0000000000c5',
} as const
function credential(
  credentialId: string,
  kind: CredentialMetadata['kind'],
  status: CredentialMetadata['status'],
  last4: string,
  ago: number,
  change: Partial<CredentialMetadata> = {},
): CredentialMetadata {
  return {
    credentialId,
    kind,
    provider: 'openai',
    status,
    revision: 1,
    fingerprint: credentialId.slice(-8),
    last4,
    createdAt: at(ago),
    lastUsedAt: status === 'active' ? at(3 * H) : null,
    expiresAt: null,
    lastRefreshedAt: null,
    refreshFailures: 0,
    lastRefreshFailureAt: null,
    lastRefreshFailureCategory: null,
    ...change,
  }
}

export const credentialRows: CredentialMetadata[] = [
  credential(credentialIds.openai, 'oauth_subscription', 'active', '', 20 * DAY, {
    lastRefreshedAt: at(2 * H),
    expiresAt: at(-6 * H),
  }),
  credential(credentialIds.anthropic, 'api_key', 'active', '9f3c', 12 * DAY, {
    provider: 'anthropic',
    lastUsedAt: null,
  }),
  credential(credentialIds.xai, 'api_key', 'active', '77d0', 5 * DAY, { provider: 'xai' }),
  credential(credentialIds.replaced, 'api_key', 'revoked', '0b6e', 90 * DAY),
]

export const reauthCredentialRows: CredentialMetadata[] = credentialRows.map((row) =>
  row.credentialId === credentialIds.openai
    ? {
        ...row,
        status: 'needs_reauth',
        lastUsedAt: at(2 * DAY),
        refreshFailures: 3,
        lastRefreshFailureAt: at(6 * H),
        lastRefreshFailureCategory: 'rejected',
      }
    : row,
)
