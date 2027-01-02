export interface CredentialMetadata {
  credentialId: string
  kind:
    | 'api_key'
    | 'oauth_subscription'
    | 'mcp_bearer'
    | 'mcp_oauth'
    | 'mcp_client'
    | 'mcp_transaction'
  provider: string
  status: 'active' | 'revoked' | 'needs_reauth'
  revision: number
  fingerprint: string
  last4: string
  createdAt: number
  lastUsedAt: number | null
  expiresAt: number | null
  lastRefreshedAt: number | null
  refreshFailures: number
  lastRefreshFailureAt: number | null
  lastRefreshFailureCategory: 'rejected' | 'transient' | 'malformed' | 'failed' | null
}

/** A started subscription sign-in: where to continue, and what finishing it needs back. */
export interface SubscriptionLoginStart {
  provider: string
  /** `device` shows a code; `redirect` asks for a URL or code; `prompt` asks for Pi's next question. */
  mode: 'redirect' | 'device' | 'prompt'
  authorizationUrl: string
  /** The code to enter on the provider's site, for `mode: 'device'`. */
  userCode?: string
  /** Pi's current question, when the sign-in is waiting on the operator. */
  prompt?: {
    type: 'text' | 'secret' | 'select' | 'manual_code'
    message: string
    placeholder?: string
    options?: { id: string; label: string }[]
  }
  /** A status line from Pi, such as exchanging the code or enabling models. */
  progress?: string
  /** Sealed for the agents Worker; pass it back unchanged. */
  login: string
  expiresAt: number
}

/** The agents a credential reaches: those whose model uses its provider, while it is not revoked. */
export interface CredentialCoverage {
  credential: CredentialMetadata
  agents: string[]
}

export interface ReviewedCredentialRevocation {
  credentialId: string
  status: 'revoked' | 'coverage_changed'
  affectedAgents: string[]
}
