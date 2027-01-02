export interface AgentCatalog {
  tools: {
    name: string
    description: string
    policy: 'allow' | 'ask'
    standardPolicy?: 'allow' | 'ask' | 'auto'
  }[]
  models: { provider: string; modelId: string; name: string }[]
  mcpTools?: Record<string, { serverName: string; remoteName: string }>
}

/** One provider the settings catalog can connect, from the installed Pi provider list. */
export interface ProviderCatalogEntry {
  id: string
  name: string
  /** Chat models Pi ships for this provider. Dynamic catalogs can be empty until a credential exists. */
  modelCount: number
  /** Whether an API key can be stored for this provider. */
  apiKey: boolean
  /** Present when Pi ships a subscription or OAuth login for this provider. */
  oauth?: {
    name: string
    subscription: boolean
    label: string
    flow: 'redirect' | 'device' | 'client'
  }
  /** Native web_search models. Absent when this provider has no native route. */
  searchModels?: SearchModelChoice[]
  /** Saved native search model, or null to use the agent's model. */
  searchModel?: string | null
}

/** A Pi catalog model that can run this provider's native web_search route. */
export interface SearchModelChoice {
  modelId: string
  name: string
}

/** The saved native web_search model for one provider. */
export interface ProviderSearchSetting {
  provider: string
  searchModel: string | null
}

/** Providers the operator can connect, and which one new agents use when one is connected. */
export interface ProviderCatalog {
  providers: ProviderCatalogEntry[]
  /** The preferred default when it has a credential, otherwise another connected provider. */
  defaultProvider: string | null
}
