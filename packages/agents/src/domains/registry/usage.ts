import type { UsagePage, UsageRow } from '../object-storage/usage.ts'
import { runBatch, prepareQuery } from '../../shared/reylo.ts'
import type { UsageQuery, UsageReport } from '../../protocol.ts'
import type { ManagementDb } from './db.ts'
import { queries } from './queries/index.ts'

function toUsageGroup(row: UsageRowFlat) {
  return {
    key: row.key,
    attempts: row.attempts,
    failed: row.failed,
    rateLimited: row.rateLimited,
    unknown: row.unknown,
    notApplicable: row.notApplicable,
    reported: {
      attempts: row.reportedAttempts,
      input: row.reportedInput,
      output: row.reportedOutput,
      cacheRead: row.reportedCacheRead,
      cacheWrite: row.reportedCacheWrite,
      totalTokens: row.reportedTotalTokens,
      reasoning: row.reportedReasoning,
      cacheWrite1h: row.reportedCacheWrite1h,
      reasoningReported: row.reportedReasoningReported,
      cacheWrite1hReported: row.reportedCacheWrite1hReported,
      payAsYouGoCatalogCostUsd: row.reportedPayAsYouGoCatalogCostUsd,
      subscriptionApiEquivalentUsd: row.reportedSubscriptionApiEquivalentUsd,
      unattributedCatalogCostUsd: row.reportedUnattributedCatalogCostUsd,
    },
    partial: {
      attempts: row.partialAttempts,
      input: row.partialInput,
      output: row.partialOutput,
      cacheRead: row.partialCacheRead,
      cacheWrite: row.partialCacheWrite,
      totalTokens: row.partialTotalTokens,
      reasoning: row.partialReasoning,
      cacheWrite1h: row.partialCacheWrite1h,
      reasoningReported: row.partialReasoningReported,
      cacheWrite1hReported: row.partialCacheWrite1hReported,
      payAsYouGoCatalogCostUsd: row.partialPayAsYouGoCatalogCostUsd,
      subscriptionApiEquivalentUsd: row.partialSubscriptionApiEquivalentUsd,
      unattributedCatalogCostUsd: row.partialUnattributedCatalogCostUsd,
    },
  }
}

export async function readUsage(
  db: ManagementDb,
  query: UsageQuery & { limit: number },
  now: number,
): Promise<UsageReport> {
  const { rows, freshness } = await readUsageSnapshot(db, query, now - 26 * 3_600_000)
  const groups = rows.slice(0, query.limit).map(toUsageGroup)
  return {
    groups,
    nextCursor: rows.length > query.limit ? (groups.at(-1)?.key ?? null) : null,
    freshness: {
      ...freshness,
      checkedAt: now,
      incomplete: freshness.pendingSources > 0,
    },
  }
}

export async function usageCheckpoint(db: ManagementDb, agentId: string) {
  return findUsageIngestion(db, agentId)
}

function bucketStatement(db: ManagementDb, row: UsageRow, agentId: string, after: number) {
  const day = new Date(row.startedAt).toISOString().slice(0, 10)
  const bucket = JSON.stringify([
    day,
    row.chargedAgentId,
    row.credentialId,
    row.credentialKind,
    row.provider,
    row.model,
    row.actorKind,
    row.usageState,
  ])
  return upsertUsageDailyStatement(db, {
    bucket,
    day,
    chargedAgentId: row.chargedAgentId,
    credentialId: row.credentialId,
    credentialKind: row.credentialKind,
    provider: row.provider,
    model: row.model,
    actorKind: row.actorKind,
    usageState: row.usageState,
    failed:
      row.status === 'failed' || row.status === 'aborted' || row.status === 'interrupted' ? 1 : 0,
    rateLimited: row.rateLimited ? 1 : 0,
    input: row.input ?? 0,
    output: row.output ?? 0,
    cacheRead: row.cacheRead ?? 0,
    cacheWrite: row.cacheWrite ?? 0,
    totalTokens: row.totalTokens ?? 0,
    reasoning: row.reasoning ?? 0,
    cacheWrite1h: row.cacheWrite1h ?? 0,
    reasoningReported: row.reasoning === null ? 0 : 1,
    cacheWrite1hReported: row.cacheWrite1h === null ? 0 : 1,
    costUsd: row.totalCost ?? 0,
    agentId,
    after,
  })
}

export async function ingestUsage(
  db: ManagementDb,
  agentId: string,
  after: number,
  page: UsagePage,
  now: number,
): Promise<void> {
  if (
    page.rows.length > 20 ||
    page.through < after ||
    page.through !== (page.rows.at(-1)?.seq ?? after)
  )
    throw new TypeError('Invalid usage ingestion page')
  let previous = after
  for (const row of page.rows) {
    if (row.seq <= previous || row.status === 'in_flight')
      throw new TypeError('Invalid terminal usage prefix')
    previous = row.seq
  }
  const [fence, release] = usageIngestionFence(db, agentId)
  await runBatch(db, [
    fence,
    insertUsageIngestionIgnoreStatement(db, agentId),
    ...page.rows.map((row) => bucketStatement(db, row, agentId, after)),
    ...page.rows.flatMap((row) =>
      row.credentialId === null
        ? []
        : [
            prepareQuery(db, queries.updateCredentialLastUsed, {
              at: row.startedAt,
              atMax: row.startedAt,
              credentialId: row.credentialId,
              agentId,
              after,
            }),
          ],
    ),
    updateUsageIngestionStatement(db, {
      through: page.through,
      updatedAt: now,
      caughtUp: !page.more,
      agentId,
      after,
    }),
    release,
  ])
}

export type UsageRowFlat = (typeof queries.listUsageByDay)['~reylo']['element']

type FreshnessRow = (typeof queries.getUsageFreshness)['~reylo']['element']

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
  const [page, status] = await db.batch<UsageRowFlat | FreshnessRow>([
    groups,
    prepareQuery(db, queries.getUsageFreshness, { staleBefore }),
  ])
  const freshness = status?.results[0]
  if (
    !page ||
    !page.results.every((row) => 'key' in row) ||
    !freshness ||
    !('pendingSources' in freshness)
  )
    throw new Error('Invalid usage snapshot')
  return { rows: page.results, freshness }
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
