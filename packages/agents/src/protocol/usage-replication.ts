export const USAGE_ACTOR_KINDS = ['user', 'agent', 'system'] as const
export const USAGE_CREDENTIAL_KINDS = ['api_key', 'oauth_subscription'] as const
export const USAGE_STATUSES = [
  'in_flight',
  'succeeded',
  'failed',
  'aborted',
  'interrupted',
] as const
export const USAGE_STATES = ['reported', 'partial', 'unknown', 'not_applicable'] as const

export interface UsageAttribution {
  chargedAgentId: string
  actorKind: (typeof USAGE_ACTOR_KINDS)[number]
  jobId?: string | null
}

export interface UsageRow {
  seq: number
  startedAt: number
  finishedAt: number | null
  chargedAgentId: string
  actorKind: (typeof USAGE_ACTOR_KINDS)[number]
  jobId: string | null
  credentialId: string | null
  credentialKind: (typeof USAGE_CREDENTIAL_KINDS)[number] | null
  provider: string
  model: string
  responseModel: string | null
  status: (typeof USAGE_STATUSES)[number]
  rateLimited: boolean
  usageState: (typeof USAGE_STATES)[number]
  input: number | null
  output: number | null
  cacheRead: number | null
  cacheWrite: number | null
  totalTokens: number | null
  reasoning: number | null
  cacheWrite1h: number | null
  inputCost: number | null
  outputCost: number | null
  cacheReadCost: number | null
  cacheWriteCost: number | null
  totalCost: number | null
  aggregatedAt: number | null
}

export interface UsagePage {
  rows: UsageRow[]
  through: number
  more: boolean
}
