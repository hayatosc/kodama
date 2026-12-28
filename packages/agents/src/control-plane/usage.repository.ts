import { prepareQuery } from '../lib/reylo.ts'
import type { UsageQuery } from '../protocol.ts'
import type { ManagementDb } from './db.ts'
import { queries } from './queries/index.ts'

export type UsageRowFlat = (typeof queries.listUsageByDay)['~reylo']['element']

type FreshnessRow = (typeof queries.getUsageFreshness)['~reylo']['element']
type TotalRow = (typeof queries.getUsageTotal)['~reylo']['element']

export async function readUsageSnapshot(
  db: ManagementDb,
  query: UsageQuery & { limit: number },
  staleBefore: number,
) {
  const groupQuery =
    query.groupBy === 'day'
      ? queries.listUsageByDay
      : query.groupBy === 'agent'
        ? queries.listUsageByAgent
        : query.groupBy === 'credential'
          ? queries.listUsageByCredential
          : queries.listUsageByModel
  const groups = prepareQuery(db, groupQuery, {
    fromDay: query.from,
    toDay: query.to,
    agentId: query.agentId ?? null,
    cursor: query.cursor ?? null,
    limit: query.limit + 1,
  })
  const [page, status, sum] = await db.batch<UsageRowFlat | FreshnessRow | TotalRow>([
    groups,
    prepareQuery(db, queries.getUsageFreshness, { staleBefore }),
    prepareQuery(db, queries.getUsageTotal, {
      fromDay: query.from,
      toDay: query.to,
      agentId: query.agentId ?? null,
    }),
  ])
  const freshness = status?.results[0]
  const total = sum?.results[0]
  if (
    !page ||
    !page.results.every((row) => 'key' in row) ||
    !freshness ||
    !('pendingSources' in freshness) ||
    !total ||
    !('reported' in total)
  )
    throw new Error('Invalid usage snapshot')
  return { rows: page.results, freshness, total }
}

export async function findUsageIngestion(db: ManagementDb, agentId: string) {
  return (await queries.getUsageIngestion.run(db, { agentId })) ?? undefined
}

export function usageIngestionFence(
  db: ManagementDb,
  agentId: string,
): readonly [open: D1PreparedStatement, close: D1PreparedStatement] {
  const operationId = crypto.randomUUID()
  return [
    prepareQuery(db, queries.insertUsageIngestionFence, { operationId, agentId }),
    prepareQuery(db, queries.deleteAgentWriteFence, { operationId }),
  ] as const
}

export function insertUsageIngestionIgnoreStatement(
  db: ManagementDb,
  agentId: string,
): D1PreparedStatement {
  return prepareQuery(db, queries.insertUsageIngestionIgnore, { agentId })
}

interface UpsertUsageDailyParams {
  bucket: string
  day: string
  chargedAgentId: string
  credentialId: string | null
  credentialKind: string | null
  provider: string
  model: string
  actorKind: string
  usageState: string
  failed: number
  rateLimited: number
  input: number
  output: number
  cacheRead: number
  cacheWrite: number
  totalTokens: number
  reasoning: number
  cacheWrite1h: number
  reasoningReported: number
  cacheWrite1hReported: number
  costUsd: number
  agentId: string
  after: number
}

export function upsertUsageDailyStatement(
  db: ManagementDb,
  params: UpsertUsageDailyParams,
): D1PreparedStatement {
  return prepareQuery(db, queries.insertUsageDailyUpsert, params)
}

export function updateUsageIngestionStatement(
  db: ManagementDb,
  params: {
    through: number
    updatedAt: number
    caughtUp: boolean
    agentId: string
    after: number
  },
): D1PreparedStatement {
  return prepareQuery(db, queries.updateUsageIngestion, params)
}
