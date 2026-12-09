/**
 * Daily consolidation and bounded ledger retention within D1's parameter limit.
 *
 * @module
 */
import { afterEach, beforeAll, describe, expect, it, vi } from 'vite-plus/test'
import { runBatch } from '../lib/reylo.ts'
import { SEARCH_VERSION, storedTerms } from '../lib/search-text.ts'
import { uuidv7 } from '../lib/uuid.ts'
import { seedOnce } from '../testing/management.ts'
import { activeContents, db, memoryAgent, parameterLimitedDb } from '../testing/memory.ts'
import { requestBody, textResponse, toolCallResponse, toolResults } from '../testing/model.ts'
import {
  countRevisionClaims,
  deleteMemoryLedgerByRun,
  insertTestLegacyRecord,
  insertTestRevisionClaims,
  listAllRevisionClaims,
  listMemoryLedgerByAction,
  listMemoryLedgerByRun,
  listMemoryTermsByRecord,
} from '../testing/test-db.repository.ts'
import { consolidateDaily, LEDGER_RETENTION_MS } from './consolidation.service.ts'
import type { ConsolidationCursor } from './consolidation.service.ts'
import type { Scope } from './store/db.ts'
import { forgetOldClaims } from './store/maintenance.service.ts'
import { findMemoryRecordById, insertMemoryRecordStatement } from './store/records.repository.ts'
import { applyOperation } from './store/records.service.ts'
import { searchMemory } from './store/search.service.ts'
import { claimRevision, recordLedger, termStatements } from './store/statements.repository.ts'

// The memory agent needs the seeded installation and its credentials.
beforeAll(seedOnce)
// Load the provider before RPC calls so Vite's module fetch is outside a short-lived DO request.
import '@earendil-works/pi-ai/api/openai-responses'

afterEach(() => vi.restoreAllMocks())

const noCursor = {
  cleanupRequiredOverrides: async () => {},
  readCursor: async () => undefined,
  writeCursor: async () => {},
}

describe('consolidation', () => {
  it.each([
    { expired: 101, remaining: 0 },
    { expired: 500, remaining: 0 },
    { expired: 501, remaining: 0 },
    { expired: 1001, remaining: 0 },
    { expired: 10001, remaining: 1 },
  ])(
    'drains up to 20 bounded batches of $expired expired rows and continues maintenance',
    async ({ expired, remaining }) => {
      const runId = uuidv7()
      // Keep both retention runs in the past so the shared D1 cutoff does not move into tomorrow.
      const now = Date.now() - 2 * 86_400_000
      const inserts = Array.from({ length: expired }, () =>
        recordLedger(
          db,
          { opId: '', jobId: 'seed', runId, actor: 'test', now: 0 },
          'write',
          'expired',
          null,
        ),
      )
      for (let offset = 0; offset < inserts.length; offset += 100) {
        await runBatch(db, inserts.slice(offset, offset + 100))
      }
      await recordLedger(
        db,
        { opId: '', jobId: 'seed', runId, actor: 'test', now },
        'write',
        'retained',
        null,
      ).run()

      try {
        const result = await consolidateDaily({
          db: parameterLimitedDb,
          now,
          forgetSettledJobs: async () => 0,
          enqueue: async () => {},
          ...noCursor,
        })

        expect(result).toEqual({ scopes: 0 })
        const rows = await listMemoryLedgerByRun(db, { runId })
        expect(rows.filter((row) => row.targetId === 'expired')).toHaveLength(remaining)
        expect(rows.filter((row) => row.targetId === 'retained')).toHaveLength(1)
        const meta = (await listMemoryLedgerByAction(db, { action: 'meta' })).filter(
          (row) => row.at === now,
        )
        expect(meta).toHaveLength(1)
        if (remaining > 0) {
          await consolidateDaily({
            db: parameterLimitedDb,
            now: now + 86400000,
            forgetSettledJobs: async () => 0,
            enqueue: async () => {},
            ...noCursor,
          })
          const later = await listMemoryLedgerByRun(db, { runId })
          expect(later.map((row) => row.targetId)).toEqual(['retained'])
        }
      } finally {
        await deleteMemoryLedgerByRun(db, { runId })
      }
    },
  )

  it('pages expired revision claims across daily runs without deleting retained claims', async () => {
    const expired = uuidv7()
    const retained = uuidv7()
    const now = LEDGER_RETENTION_MS + 1
    const nextDay = now + 86_400_000
    // Bulk fixture claims have claimed_at = 0. The retained claim reaches (but does not
    // cross) the rollback boundary on the second day.
    await insertTestRevisionClaims(db, { target: 'record', targetId: expired, count: 10_501 })
    await claimRevision(
      db,
      {
        opId: uuidv7(),
        jobId: 'seed',
        runId: 'seed',
        actor: 'test',
        now: nextDay - LEDGER_RETENTION_MS,
      },
      'record',
      retained,
      1,
    ).run()
    const consolidate = (at: number) =>
      consolidateDaily({
        db: parameterLimitedDb,
        now: at,
        forgetSettledJobs: async () => 0,
        enqueue: async () => {},
        ...noCursor,
      })
    expect(await forgetOldClaims(parameterLimitedDb, now - LEDGER_RETENTION_MS)).toBe(500)
    await consolidate(now)
    expect(await countRevisionClaims(db, expired)).toBe(1)
    expect(await countRevisionClaims(db, retained)).toBe(1)
    await consolidate(nextDay)
    expect(await countRevisionClaims(db, expired)).toBe(0)
    expect(await countRevisionClaims(db, retained)).toBe(1)
  })

  it('drains settled jobs until empty but caps work when a backlog remains', async () => {
    const now = Date.now()
    const forget = vi
      .fn<(before: number) => Promise<number>>()
      .mockResolvedValueOnce(500)
      .mockResolvedValueOnce(500)
      .mockResolvedValueOnce(1)
      .mockResolvedValue(0)
    await consolidateDaily({
      db,
      now,
      forgetSettledJobs: forget,
      enqueue: async () => {},
      ...noCursor,
    })
    expect(forget).toHaveBeenCalledTimes(4)
    expect(forget).toHaveBeenCalledWith(now - 30 * 86400000)
    forget.mockReset().mockResolvedValue(500)
    await consolidateDaily({
      db,
      now,
      forgetSettledJobs: forget,
      enqueue: async () => {},
      ...noCursor,
    })
    expect(forget).toHaveBeenCalledTimes(20)
  })

  it('merges duplicates of a changed scope and drops ledger rows past the rollback window', async () => {
    const agentId = uuidv7()
    const now = Date.now()
    for (const content of ['The CI runs on Linux', 'CI runs on Linux machines']) {
      await applyOperation(
        db,
        { opId: uuidv7(), jobId: 'seed', runId: 'seed', actor: 'test', now },
        {
          type: 'write',
          record: {
            scope: `agent:${agentId}`,
            kind: 'fact',
            content,
            origin: 'remember',
            sourceAgentId: agentId,
            sourceEntries: { from: 1, to: 1 },
            observedAt: now,
          },
        },
      )
    }
    await recordLedger(
      db,
      { opId: '', jobId: 'seed', runId: 'ancient', actor: 'test', now: 0 },
      'write',
      agentId,
      null,
    ).run()
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (_input, init) => {
      const body = requestBody(init)
      const step = toolResults(body)
      if (!body.includes(`Job: consolidate scope agent:${agentId}`)) {
        return step === 0
          ? toolCallResponse({ name: 'memory_decline', arguments: { reason: 'test' } })
          : textResponse('Declined.')
      }
      if (step === 0) return toolCallResponse({ name: 'list_records', arguments: {} })
      if (step === 1) {
        const duplicate = /id=(\S+) revision=(\d+) kind=fact[^\n]*: CI runs on Linux machines/.exec(
          body.replaceAll('\\n', '\n'),
        )
        return toolCallResponse({
          name: 'memory_invalidate',
          arguments: {
            id: duplicate?.[1] ?? '',
            revision: Number(duplicate?.[2]),
            reason: 'duplicate',
          },
        })
      }
      return textResponse('Consolidated.')
    })

    const result = await memoryAgent().consolidate(Date.now() + 1)

    expect(result.scopes).toBeGreaterThanOrEqual(1)
    await expect
      .poll(() => activeContents(agentId), { timeout: 10_000 })
      .toEqual(['The CI runs on Linux'])
    const ancient = await listMemoryLedgerByRun(db, { runId: 'ancient' })
    expect(ancient).toEqual([])
    const meta = await listMemoryLedgerByAction(db, { action: 'meta' })
    expect(meta.length).toBeGreaterThan(0)
  })

  it('drops revision claims past 90 days and rebuilds terms of an older search version', async () => {
    const now = Date.now()
    const agentId = uuidv7()
    const content = 'このリポジトリでは pnpm を使う'
    const claim = (targetId: string, claimedAt: number) =>
      claimRevision(
        db,
        { opId: uuidv7(), jobId: 'claim', runId: 'claim', actor: 'test', now: claimedAt },
        'record',
        targetId,
        1,
      )
    await runBatch(db, [
      claim(`${agentId}-expired`, now - LEDGER_RETENTION_MS - 1),
      claim(`${agentId}-kept`, now - LEDGER_RETENTION_MS + 1),
      insertMemoryRecordStatement(db, {
        id: agentId,
        scope: `agent:${agentId}`,
        kind: 'fact',
        content,
        searchVersion: SEARCH_VERSION - 1,
        origin: 'remember',
        sourceAgentId: agentId,
        sourceEntryFrom: null,
        sourceEntryTo: null,
        runId: 'old-index',
        importance: 0.5,
        required: false,
        overrides: null,
        observedAt: now,
        createdAt: now,
        updatedAt: now,
      }),
      ...termStatements(db, agentId, 'stale'),
    ])

    await consolidateDaily({
      db,
      now,
      forgetSettledJobs: async () => 0,
      enqueue: async () => {},
      ...noCursor,
    })

    expect(LEDGER_RETENTION_MS).toBe(90 * 86400000)
    const claims = await listAllRevisionClaims(db)
    expect(claims.map((row) => row.targetId).filter((id) => id.startsWith(agentId))).toEqual([
      `${agentId}-kept`,
    ])
    const terms = await listMemoryTermsByRecord(db, { recordId: agentId })
    expect(terms.map((row) => row.term).sort()).toEqual([...storedTerms(content)].sort())
    const row = await findMemoryRecordById(db, agentId)
    expect(row?.searchVersion).toBe(SEARCH_VERSION)
    const found = await searchMemory(db, { query: '使う', scopes: [`agent:${agentId}`], now })
    expect(found.map((record) => record.id)).toEqual([agentId])
  })

  it('finishes a 201-scope window and picks up intervening changes without gaps', async () => {
    const day = 86_400_000
    const firstRun = Date.now() + 10 * day
    // The successor includes names below the pending cursor and starts exactly at its upper bound.
    const daily = changedScopeRun()
    expect(await daily.run(firstRun - 1)).toEqual([])
    const older = await seedChangedScopes('older', 201, firstRun - 1)
    expect(await daily.run(firstRun)).toEqual(older.slice(0, 200))
    const newer = await seedChangedScopes('intervening', 200, firstRun)
    const missed = await seedChangedScopes('missed', 1, firstRun + day + 1)
    expect(await daily.run(firstRun + 2 * day)).toEqual([
      ...older.slice(200),
      ...newer.slice(0, 199),
    ])
    const latest = await seedChangedScopes('latest', 1, firstRun + 2 * day)
    expect(await daily.run(firstRun + 3 * day)).toEqual([...newer.slice(199), ...missed, ...latest])
    expect(await daily.run(firstRun + 4 * day)).toEqual([])
  })

  it('schedules a record whose pre-cutoff write batch commits after the scan', async () => {
    const day = 86_400_000
    const cutoff = Date.now() + 30 * day
    const startedAt = cutoff - 1
    const agentId = uuidv7()
    const scope: Scope = `agent:${agentId}`
    const daily = changedScopeRun()
    const result = await applyOperation(
      db,
      {
        opId: uuidv7(),
        jobId: 'late-write',
        runId: 'late-write',
        actor: 'test',
        now: startedAt,
        beforeBatch: async () => {
          expect(await daily.run(cutoff)).toEqual([])
        },
      },
      {
        type: 'write',
        record: {
          scope,
          kind: 'event',
          content: 'Committed after the scan',
          origin: 'extraction',
          sourceAgentId: agentId,
          observedAt: startedAt,
        },
      },
    )
    if (result.status !== 'applied') throw new Error(`Unexpected write result: ${result.status}`)
    expect(await findMemoryRecordById(db, result.recordId)).toMatchObject({ updatedAt: startedAt })
    expect(await daily.run(cutoff + day)).toEqual([scope])
    expect(await daily.run(cutoff + 2 * day)).toEqual([])
  })

  it('recovers undated overflow when upgrading a legacy scope cursor', async () => {
    const before = Date.UTC(2000, 0, 10)
    const updatedAt = before - 3 * 86_400_000
    const older: Scope[] = []
    for (const agentId of ['legacy-a', 'legacy-b']) {
      const scope: Scope = `agent:${agentId}`
      older.push(scope)
      await insertTestLegacyRecord(db, {
        id: uuidv7(),
        scope,
        agentId,
        searchVersion: SEARCH_VERSION,
        updatedAt,
      })
    }
    const daily = changedScopeRun('agent:zzzz')
    expect(await daily.run(before)).toEqual(older)
    expect(await daily.run(before + 86_400_000)).toEqual([])
    const pending = changedScopeRun({
      since: updatedAt,
      pending: { before, after: 'agent:legacy-a' },
    })
    expect(await pending.run(before + 86_400_000)).toEqual(['agent:legacy-b'])
    expect(await pending.run(before + 2 * 86_400_000)).toEqual([])
  })
})

/** Use real D1 but collect queue admissions instead of triggering hundreds of model calls. */
function changedScopeRun(initial?: Scope | ConsolidationCursor) {
  let cursor: ConsolidationCursor | Scope | undefined = initial
  return {
    async run(now: number) {
      const scopes: Scope[] = []
      const result = await consolidateDaily({
        db: parameterLimitedDb,
        now,
        forgetSettledJobs: async () => 0,
        cleanupRequiredOverrides: async () => {},
        enqueue: async (job) => {
          if (job.kind !== 'consolidate') throw new Error('Expected a consolidation job')
          scopes.push(job.scope)
        },
        readCursor: async () => cursor,
        writeCursor: async (next) => {
          cursor = next
        },
      })
      expect(result.scopes).toBe(scopes.length)
      return scopes
    },
  }
}

async function seedChangedScopes(prefix: string, count: number, at: number) {
  const scopes: Scope[] = []
  const inserts = Array.from({ length: count }, (_, index) => {
    const agent = `${prefix}-${String(index).padStart(3, '0')}`
    const scope: Scope = `agent:${agent}`
    scopes.push(scope)
    return insertMemoryRecordStatement(db, {
      id: uuidv7(),
      scope,
      kind: 'fact',
      content: 'A change',
      searchVersion: SEARCH_VERSION,
      origin: 'remember',
      sourceAgentId: agent,
      sourceEntryFrom: null,
      sourceEntryTo: null,
      runId: 'cursor',
      importance: 0.5,
      required: false,
      overrides: null,
      observedAt: at,
      createdAt: at,
      updatedAt: at,
    })
  })
  for (let i = 0; i < inserts.length; i += 100) await runBatch(db, inserts.slice(i, i + 100))
  return scopes
}
