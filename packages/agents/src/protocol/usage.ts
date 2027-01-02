export interface UsageQuery {
  agentId?: string
  from: string
  to: string
  groupBy: 'day' | 'agent' | 'credential' | 'model'
  cursor?: string
  limit?: number
}

export interface UsageTotals {
  attempts: number
  input: number
  output: number
  cacheRead: number
  cacheWrite: number
  totalTokens: number
  reasoning: number
  cacheWrite1h: number
  reasoningReported: number
  cacheWrite1hReported: number
  payAsYouGoCatalogCostUsd: number
  subscriptionApiEquivalentUsd: number
  unattributedCatalogCostUsd: number
}

export interface UsageGroup {
  key: string
  attempts: number
  failed: number
  rateLimited: number
  unknown: number
  notApplicable: number
  reported: UsageTotals
  partial: UsageTotals
}

export interface UsageReport {
  groups: UsageGroup[]
  nextCursor: string | null
  freshness: {
    sources: number
    pendingSources: number
    oldestCheckedAt: number | null
    checkedAt: number
    incomplete: boolean
  }
}
