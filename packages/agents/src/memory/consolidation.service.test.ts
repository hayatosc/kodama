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
  insertTestRevisionClaims,
  listAllRevisionClaims,
  listMemoryLedgerByAction,
  listMemoryLedgerByRun,
  listMemoryTermsByRecord,
} from '../testing/test-db.repository.ts'
import { consolidateDaily, LEDGER_RETENTION_MS } from './consolidation.service.ts'
import type { Scope } from './store/db.ts'
import { changedScopes, forgetOldClaims } from './store/maintenance.service.ts'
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
      const now = Date.now()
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

    const result = await memoryAgent().consolidate(now)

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

  it('continues from the scope where the previous run stopped and wraps around', async () => {
    // A window in the future holds only this test's changes.
    const at = Date.now() + 10 * 86400000
    const scopes: Scope[] = []
    for (let index = 0; index < 3; index++) {
      const agentId = uuidv7()
      scopes.push(`agent:${agentId}`)
      await applyOperation(
        db,
        { opId: uuidv7(), jobId: 'cursor', runId: 'cursor', actor: 'test', now: at },
        {
          type: 'write',
          record: {
            scope: `agent:${agentId}`,
            kind: 'fact',
            content: `Changed scope ${index}`,
            origin: 'remember',
            sourceAgentId: agentId,
            sourceEntries: { from: 1, to: 1 },
            observedAt: at,
          },
        },
      )
    }
    const [first, second, third] = scopes.sort()
    if (first === undefined || second === undefined || third === undefined) {
      throw new Error('Missing scopes')
    }

    expect(await changedScopes(db, at, undefined, 2)).toEqual([first, second])
    expect(await changedScopes(db, at, second, 2)).toEqual([third, first])

    const enqueued: string[] = []
    let cursor: Scope | undefined = first
    await consolidateDaily({
      db,
      now: at,
      forgetSettledJobs: async () => 0,
      enqueue: async (job) => {
        if (job.kind === 'consolidate' && scopes.includes(job.scope)) enqueued.push(job.scope)
      },
      cleanupRequiredOverrides: async () => {},
      readCursor: async () => cursor,
      writeCursor: async (scope) => {
        cursor = scope
      },
    })
    expect(enqueued).toEqual([second, third, first])
    expect(cursor).toBe(first)
  })
})
