import type { CredentialStore } from '@earendil-works/pi-ai'
import type { AgentEnv } from '../../env.ts'
import type { LocalDb } from '../object-storage/db.ts'
import type { Refusal } from '../agent/runtime/guard.ts'

export interface WorkspaceReplyDeps {
  env: AgentEnv
  storage: DurableObjectStorage
  agentId: () => string
  local: () => Promise<LocalDb>
  credentials: {
    store: CredentialStore
    scoped: (
      observe: (selection: {
        credentialId: string
        kind: 'api_key' | 'oauth_subscription'
      }) => void,
    ) => CredentialStore
  }
  refusal: Refusal
}
