/** Pi catalog fields that decide whether native search may lower reasoning. */
export interface SearchModel {
  provider: string
  api: string
  id: string
  baseUrl: string
  reasoning?: boolean
  thinkingLevelMap?: {
    off?: string | null
    minimal?: string | null
    low?: string | null
  }
}

const ROUTES = [
  {
    provider: 'openai',
    api: 'openai-responses',
    base: 'https://api.openai.com/v1',
    endpoint: 'https://api.openai.com/v1/responses',
    dialect: 'responses',
  },
  {
    provider: 'xai',
    api: 'openai-responses',
    base: 'https://api.x.ai/v1',
    endpoint: 'https://api.x.ai/v1/responses',
    dialect: 'responses',
  },
  {
    provider: 'anthropic',
    api: 'anthropic-messages',
    base: 'https://api.anthropic.com',
    endpoint: 'https://api.anthropic.com/v1/messages',
    dialect: 'anthropic-messages',
  },
  {
    provider: 'deepseek',
    api: 'openai-completions',
    base: 'https://api.deepseek.com',
    endpoint: 'https://api.deepseek.com/anthropic/v1/messages',
    dialect: 'deepseek-messages',
  },
  {
    provider: 'google',
    api: 'google-generative-ai',
    base: 'https://generativelanguage.googleapis.com/v1beta',
    endpoint: 'https://generativelanguage.googleapis.com/v1beta',
    dialect: 'google',
  },
] as const

export type NativeSearchRoute = (typeof ROUTES)[number]

export function searchRoute(
  model: SearchModel,
  mode: 'auto' | 'keyless' = 'auto',
): NativeSearchRoute | undefined {
  if (mode === 'keyless') return undefined
  return ROUTES.find(
    (route) =>
      route.provider === model.provider && route.api === model.api && route.base === model.baseUrl,
  )
}

/** Providers with a native web_search route. Derived from `ROUTES`, not a second list. */
export function nativeSearchProviders(): string[] {
  return [...new Set(ROUTES.map((route) => route.provider))]
}

/**
 * The model that runs native web_search. A saved id is used only when it is still in the
 * catalog and matches `searchRoute`; otherwise the agent's own model is used.
 */
export function chooseSearchModel<T extends SearchModel>(
  agentModel: T,
  configured: string | null | undefined,
  lookup: (provider: string, id: string) => T | undefined,
  mode: 'auto' | 'keyless' = 'auto',
): T {
  if (mode === 'keyless' || !configured) return agentModel
  const candidate = lookup(agentModel.provider, configured)
  if (
    !candidate ||
    candidate.provider !== agentModel.provider ||
    candidate.id !== configured ||
    !searchRoute(candidate, mode)
  )
    return agentModel
  return candidate
}

export function requireSearchCredential(route: NativeSearchRoute, kind: string): void {
  if (kind === 'api_key' || (route.provider === 'openai' && kind === 'oauth_subscription')) return
  throw new Error('unsupported_credential_kind')
}
