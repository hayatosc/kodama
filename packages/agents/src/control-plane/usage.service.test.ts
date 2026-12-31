import { env } from 'cloudflare:workers'
import { expect, it, vi } from 'vite-plus/test'
import { findCredentialById } from '../credentials/vault.repository.ts'
import { registerTestCredentials } from '../testing/credentials.ts'
import { agentService, newAgentId } from '../testing/management.ts'
import {
  getUsageIngestionByAgent,
  listUsageDailyByAgent,
  upsertTestIngestionCaughtUp,
} from '../testing/test-db.repository.ts'
import { usageRecord } from '../testing/usage.ts'
import { managementDb } from './db.ts'
import { ingestUsage, readUsage, usageCheckpoint } from './usage.service.ts'

const db = managementDb(env.MANAGEMENT_DB)

it('atomically ingests duplicate concurrent pages once, keeping late-day usage and last-used monotonic', async () => {
  const agentId = await newAgentId()
  const credentialId = (await registerTestCredentials())['openai']
  if (!credentialId) throw new Error('Missing test credential')
  const row = usageRecord({ chargedAgentId: agentId, credentialId, credentialKind: 'api_key' })
  const page = { rows: [row], through: 1, more: false }
  await Promise.all([ingestUsage(db, agentId, 0, page, 1), ingestUsage(db, agentId, 0, page, 2)])
  expect((await usageCheckpoint(db, agentId))?.lastSeq).toBe(1)
  const first = await listUsageDailyByAgent(db, { chargedAgentId: agentId })
  expect(first).toHaveLength(1)
  expect(first[0]).toMatchObject({ day: '2026-10-26', attempts: 1, totalTokens: 12, costUsd: 0.05 })
  await ingestUsage(
    db,
    agentId,
    1,
    { rows: [{ ...row, seq: 2, startedAt: row.startedAt - 1000 }], through: 2, more: false },
    3,
  )
  await ingestUsage(db, agentId, 0, page, 4)
  expect((await findCredentialById(db, credentialId))?.lastUsedAt).toBe(row.startedAt)
  expect((await listUsageDailyByAgent(db, { chargedAgentId: agentId }))[0]?.attempts).toBe(2)
})

it('separates completeness and subscription reference amounts and supports all stable grouping pages', async () => {
  const agentId = await newAgentId()
  const rows = [
    usageRecord({ seq: 1, chargedAgentId: agentId, credentialId: null, credentialKind: 'api_key' }),
    usageRecord({
      seq: 2,
      chargedAgentId: agentId,
      credentialId: null,
      credentialKind: 'oauth_subscription',
      startedAt: Date.parse('2026-10-27T00:00:00Z'),
    }),
    usageRecord({ seq: 3, chargedAgentId: agentId, usageState: 'partial', status: 'failed' }),
    usageRecord({
      seq: 4,
      chargedAgentId: agentId,
      usageState: 'unknown',
      input: null,
      output: null,
      cacheRead: null,
      cacheWrite: null,
      totalTokens: null,
      totalCost: null,
      status: 'interrupted',
    }),
  ]
  await ingestUsage(db, agentId, 0, { rows, through: 4, more: false }, Date.now())
  const query = {
    agentId,
    from: '2026-10-26',
    to: '2026-10-28',
    groupBy: 'agent',
    limit: 50,
  } as const
  const result = await agentService().usage(query)
  expect(result.groups).toHaveLength(1)
  expect(result.groups[0]).toMatchObject({
    attempts: 4,
    unknown: 1,
    reported: {
      attempts: 2,
      totalTokens: 24,
      reasoningReported: 0,
      payAsYouGoCatalogCostUsd: 0.05,
      subscriptionApiEquivalentUsd: 0.05,
    },
    partial: { attempts: 1, totalTokens: 12, unattributedCatalogCostUsd: 0.05 },
  })
  expect(result.freshness.incomplete).toBe(true)
  const [only] = result.groups
  if (!only) throw new Error('Missing usage group')
  expect(result.total).toEqual({
    attempts: 4,
    failed: only.failed,
    unknown: 1,
    reported: 2,
    partial: 1,
    totalTokens: only.reported.totalTokens + only.partial.totalTokens,
    payAsYouGoCatalogCostUsd:
      only.reported.payAsYouGoCatalogCostUsd + only.partial.payAsYouGoCatalogCostUsd,
    subscriptionApiEquivalentUsd:
      only.reported.subscriptionApiEquivalentUsd + only.partial.subscriptionApiEquivalentUsd,
  })
  for (const groupBy of ['day', 'credential', 'model', 'agent'] as const) {
    const all = await readUsage(db, { ...query, groupBy }, Date.now())
    const first = await readUsage(db, { ...query, groupBy, limit: 1 }, Date.now())
    expect(first.total).toEqual(result.total)
    const seen = [...first.groups]
    let cursor = first.nextCursor
    while (cursor) {
      const next = await readUsage(db, { ...query, groupBy, limit: 1, cursor }, Date.now())
      seen.push(...next.groups)
      cursor = next.nextCursor
    }
    expect(seen).toEqual(all.groups)
  }
})

it('rejects invalid ranges without provisioning identities or changing usage', async () => {
  const query = { from: '2026-10-26', to: '2026-10-28', groupBy: 'day' } as const
  for (const invalid of [
    { ...query, from: '2026-02-30' },
    { ...query, to: query.from },
    { ...query, from: '2024-01-01' },
    { ...query, limit: 201 },
    { ...query, agentID: '0190a000-0000-7000-8000-000000000000' },
  ]) {
    await expect(Promise.resolve(agentService().usage(invalid))).rejects.toThrow()
  }
  await agentService().usage(query)
})

it('rolls back additions and the checkpoint when a statement in the batch fails', async () => {
  const agentId = await newAgentId()
  const first = usageRecord({ chargedAgentId: agentId })
  const rows = [first, usageRecord({ seq: 2, chargedAgentId: agentId, input: NaN })]
  await expect(ingestUsage(db, agentId, 0, { rows, through: 2, more: false }, 1)).rejects.toThrow()
  expect(await usageCheckpoint(db, agentId)).toBeUndefined()
  expect(await listUsageDailyByAgent(db, { chargedAgentId: agentId })).toEqual([])
  await ingestUsage(db, agentId, 0, { rows: [first], through: 1, more: false }, 2)
  expect((await usageCheckpoint(db, agentId))?.lastSeq).toBe(1)
})

it('rejects a nonterminal or out-of-order page before writing any checkpoint', async () => {
  const agentId = await newAgentId()
  await expect(
    ingestUsage(
      db,
      agentId,
      0,
      { rows: [usageRecord({ status: 'in_flight' })], through: 1, more: false },
      1,
    ),
  ).rejects.toThrow()
  expect(await usageCheckpoint(db, agentId)).toBeUndefined()
  expect(await getUsageIngestionByAgent(db, { agentId })).toBeNull()
})

it('reports usage as fresh once every source is ingested, however its rows were measured', async () => {
  const agentId = await newAgentId()
  const startedAt = Date.parse('2026-10-27T00:00:00Z')
  const rows = [
    usageRecord({ seq: 1, chargedAgentId: agentId, startedAt }),
    usageRecord({ seq: 2, chargedAgentId: agentId, startedAt, usageState: 'partial' }),
    usageRecord({ seq: 3, chargedAgentId: agentId, startedAt, usageState: 'unknown' }),
  ]
  await ingestUsage(db, agentId, 0, { rows, through: 3, more: false }, Date.now())
  const now = Date.now()
  await upsertTestIngestionCaughtUp(db, { at: now })
  const report = await readUsage(
    db,
    { agentId, from: '2026-10-27', to: '2026-10-28', groupBy: 'agent', limit: 50 },
    now,
  )
  expect(report.groups[0]).toMatchObject({ unknown: 1, partial: { attempts: 1 } })
  expect(report.freshness).toMatchObject({ pendingSources: 0, incomplete: false })
})

it('keeps an empty page incomplete if the last pending source commits before delivery', async () => {
  const now = Date.now()
  await newAgentId()
  await upsertTestIngestionCaughtUp(db, { at: now })
  const agentId = await newAgentId()
  const query = { agentId, from: '2026-10-26', to: '2026-10-28', groupBy: 'day', limit: 1 } as const
  const batch = db.batch.bind(db)
  vi.spyOn(db, 'batch').mockImplementationOnce(async (statements) => {
    expect(statements).toHaveLength(3)
    const snapshot = await batch(statements)
    await ingestUsage(
      db,
      agentId,
      0,
      {
        rows: [usageRecord({ chargedAgentId: agentId })],
        through: 1,
        more: false,
      },
      now,
    )
    return snapshot
  })
  const before = await readUsage(db, query, now)
  expect(before.groups).toEqual([])
  expect(before.freshness).toMatchObject({ pendingSources: 1, incomplete: true })
  const after = await readUsage(db, query, now)
  expect(after.groups).toHaveLength(1)
  expect(after.freshness).toMatchObject({ pendingSources: 0, incomplete: false })
})
