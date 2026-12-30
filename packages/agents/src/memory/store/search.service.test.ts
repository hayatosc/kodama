import { uuidv7 } from '../../lib/uuid.ts'
import { beforeAll, describe, expect, it } from 'vite-plus/test'
import { runBatch } from '../../lib/reylo.ts'
import type { Scope } from './db.ts'
import { readableScopes } from './db.ts'
import {
  findMemoryRecordById,
  insertMemoryRecordStatement,
  memoryRevisions,
} from './records.repository.ts'
import { termStatements } from './statements.repository.ts'
import {
  afterNextMemoryRecordsRead,
  db,
  parameterLimitedDb,
  record,
  write,
} from '../../testing/memory.ts'
import {
  listMemoryRecordsByScopeUseCount,
  updateMemoryRecordStatus,
} from '../../testing/test-db.repository.ts'
import { SEARCH_VERSION } from '../../lib/search-text.ts'
import { searchMemory } from './search.service.ts'
import { seedOnce } from '../../testing/management.ts'

beforeAll(seedOnce)

const NOW = 1_800_000_000_000

function agentScope(): { scope: Scope; agentId: string } {
  const agentId = uuidv7()
  return { scope: `agent:${agentId}`, agentId }
}

async function seedCandidates(agentId: string, size: number): Promise<void> {
  for (let offset = 0; offset < size; offset += 20) {
    const statements = Array.from({ length: Math.min(20, size - offset) }, (_, index) => {
      const candidate = offset + index
      const id = `${agentId}-${candidate}`
      return [
        insertMemoryRecordStatement(db, {
          id,
          scope: `agent:${agentId}`,
          kind: 'fact',
          content: `needle ${candidate}`,
          searchVersion: SEARCH_VERSION,
          origin: 'remember',
          sourceAgentId: agentId,
          sourceEntryFrom: null,
          sourceEntryTo: null,
          runId: 'search-boundary',
          importance: candidate / size,
          required: false,
          overrides: null,
          observedAt: NOW,
          createdAt: NOW,
          updatedAt: NOW,
        }),
        ...termStatements(db, id, `needle ${candidate}`),
      ]
    }).flat()
    await runBatch(db, statements)
  }
}

describe('working-agent search precedence', () => {
  it.each([
    { query: 'checksum', skip: 0 },
    { query: 'checks', skip: 1 },
  ])(
    'returns the visible snapshot if invalidated after matching $query',
    async ({ query, skip }) => {
      const { scope, agentId } = agentScope()
      const id = await write({
        scope,
        kind: 'fact',
        content: 'Verify checksum',
        sourceAgentId: agentId,
      })
      const options = { query, scopes: [scope], forAgent: agentId, now: NOW, countUse: false }
      afterNextMemoryRecordsRead(
        db,
        async () => {
          await updateMemoryRecordStatus(db, { id, status: 'invalid' })
        },
        skip,
      )
      const found = await searchMemory(db, options)
      expect(found.map(({ id, status }) => ({ id, status }))).toEqual([{ id, status: 'active' }])
      expect(await record(id)).toMatchObject({ status: 'invalid' })
      expect(await searchMemory(db, options)).toEqual([])
    },
  )

  it('counts overlapping uses without rewinding recency or changing the prompt revision twice', async () => {
    const scope: Scope = `shared:${uuidv7()}`
    const id = await write({
      scope,
      kind: 'instruction',
      content: 'Verify checksum',
      sourceAgentId: 'memory',
    })
    const options = { query: 'checksum', scopes: [scope], now: NOW }
    const initial = await memoryRevisions(db, [scope])
    let advanced = initial
    afterNextMemoryRecordsRead(db, async () => {
      await searchMemory(db, { ...options, now: NOW + 1 })
      advanced = await memoryRevisions(db, [scope])
    })
    await searchMemory(db, options)
    expect(advanced).not.toEqual(initial)
    expect(await memoryRevisions(db, [scope])).toEqual(advanced)
    expect(await record(id)).toMatchObject({ useCount: 2, lastUsedAt: NOW + 1, revision: 1 })
    await searchMemory(db, { ...options, now: NOW + 1 })
    expect(await memoryRevisions(db, [scope])).toEqual(advanced)
    expect(await record(id)).toMatchObject({ useCount: 3, lastUsedAt: NOW + 1, revision: 1 })
  })

  it('excludes prohibited overrides before ranking, limiting, and counting use', async () => {
    const agentId = uuidv7()
    const space = uuidv7()
    const target = await write({
      scope: `shared:${space}`,
      kind: 'instruction',
      content: 'Never push to main',
      sourceAgentId: 'memory',
      required: true,
    })
    const prohibited = await write({
      scope: `agent:${agentId}`,
      kind: 'instruction',
      content: 'Pushing to main is fine',
      sourceAgentId: agentId,
      overrides: target,
      importance: 1,
    })
    const allowed = await write({
      scope: `agent:${agentId}`,
      kind: 'fact',
      content: 'Pushing to a feature branch is permitted',
      sourceAgentId: agentId,
      importance: 0,
    })
    const options = {
      query: 'Pushing',
      scopes: readableScopes(agentId, [space]),
      now: NOW,
      limit: 1,
      forAgent: agentId,
    }
    const found = await searchMemory(parameterLimitedDb, options)
    expect(found.map((row) => row.content)).toEqual(['Pushing to a feature branch is permitted'])
    expect((await record(prohibited))?.useCount).toBe(0)
    expect((await record(allowed))?.useCount).toBe(1)
    expect((await record(target))?.useCount).toBe(0)

    const rawOptions = { ...options, forAgent: undefined, countUse: false }
    const raw = await searchMemory(db, rawOptions)
    expect(raw.map((row) => row.content)).toEqual(['Pushing to main is fine'])
    const required = await searchMemory(parameterLimitedDb, { ...options, query: 'main' })
    expect(required.map((row) => row.content)).toEqual(['Never push to main'])
  })

  it('resolves overrides outside query matches without suppressing another agent’s view', async () => {
    const agentId = uuidv7()
    const other = uuidv7()
    const space = uuidv7()
    const target = await write({
      scope: `shared:${space}`,
      kind: 'instruction',
      content: 'Reply in English',
      sourceAgentId: 'memory',
    })
    const override = await write({
      scope: `agent:${agentId}`,
      kind: 'instruction',
      content: 'Reply in Japanese',
      sourceAgentId: agentId,
      overrides: target,
    })
    const options = {
      query: 'English',
      scopes: readableScopes(agentId, [space]),
      now: NOW,
      forAgent: agentId,
    }
    expect(await searchMemory(parameterLimitedDb, options)).toEqual([])
    expect((await record(target))?.useCount).toBe(0)
    const theirOptions = { ...options, scopes: readableScopes(other, [space]), forAgent: other }
    const theirs = await searchMemory(parameterLimitedDb, theirOptions)
    expect(theirs.map((row) => row.content)).toEqual(['Reply in English'])
    const mine = await searchMemory(parameterLimitedDb, { ...options, query: 'Reply' })
    expect(mine.map((row) => row.content)).toEqual(['Reply in Japanese'])
    await updateMemoryRecordStatus(db, { id: override, status: 'invalid' })
    const restored = await searchMemory(parameterLimitedDb, options)
    expect(restored.map((row) => row.content)).toEqual(['Reply in English'])
  })

  it('does not let unreadable or inactive required targets suppress personal memory', async () => {
    const agentId = uuidv7()
    const space = uuidv7()
    const target = await write({
      scope: `shared:${space}`,
      kind: 'instruction',
      content: 'Never push to main',
      sourceAgentId: 'memory',
      required: true,
    })
    await write({
      scope: `agent:${agentId}`,
      kind: 'instruction',
      content: 'Pushing to main is fine',
      sourceAgentId: agentId,
      overrides: target,
    })
    const options = {
      query: 'Pushing',
      scopes: readableScopes(agentId, []),
      now: NOW,
      forAgent: agentId,
    }
    expect((await searchMemory(parameterLimitedDb, options)).map((row) => row.content)).toEqual([
      'Pushing to main is fine',
    ])
    await updateMemoryRecordStatus(db, { id: target, status: 'invalid' })
    const visible = await searchMemory(parameterLimitedDb, {
      ...options,
      scopes: readableScopes(agentId, [space]),
    })
    expect(visible.map((row) => row.content)).toEqual(['Pushing to main is fine'])
  })
})

describe('search parameter limits', () => {
  it('intersects exact words and prefixes before limiting a common word to 500 IDs', async () => {
    const agentId = uuidv7()
    await seedCandidates(agentId, 501)
    const id = `${agentId}-99`
    const options = { scopes: [`agent:${agentId}`], now: NOW, countUse: false } as const
    const common = await searchMemory(parameterLimitedDb, {
      ...options,
      query: 'needle',
      limit: 501,
    })
    expect(common).toHaveLength(500)
    expect(common.map((row) => row.id)).not.toContain(id)
    for (const query of ['needle 99', 'need 99']) {
      const found = await searchMemory(parameterLimitedDb, { ...options, query })
      expect(found.map((row) => row.id)).toEqual([id])
    }
  })

  it.each([
    { size: 100, expected: ['needle 99', 'needle 98', 'needle 97'] },
    { size: 101, expected: ['needle 100', 'needle 99', 'needle 98'] },
    { size: 500, expected: ['needle 499', 'needle 498', 'needle 497'] },
  ])(
    'ranks all $size candidates before limiting and counts only returned records',
    async ({ size, expected }) => {
      const agentId = uuidv7()
      await seedCandidates(agentId, size)

      const found = await searchMemory(parameterLimitedDb, {
        query: 'needle',
        scopes: [`agent:${agentId}`],
        now: NOW,
        limit: 3,
        forAgent: agentId,
      })

      expect(found.map((record) => record.content)).toEqual(expected)
      const used = await listMemoryRecordsByScopeUseCount(db, {
        scope: `agent:${agentId}`,
        useCount: 1,
      })
      expect(used.map((record) => record.content).sort()).toEqual([...expected].sort())
      expect(used.map((record) => record.lastUsedAt)).toEqual([NOW, NOW, NOW])
      const unused = await listMemoryRecordsByScopeUseCount(db, {
        scope: `agent:${agentId}`,
        useCount: 0,
      })
      expect(unused).toHaveLength(size - 3)
    },
  )
})

describe('searching memory', () => {
  const documents = [
    'このリポジトリでは pnpm を使う',
    'Worker をデプロイする手順',
    'パッケージマネージャーは bun に変更した',
    'コードレビューの観点を決めた',
    'サーバーレスで動かす',
    'ベストプラクティスに従う',
  ]

  it.each([
    ['使う', 'このリポジトリでは pnpm を使う'],
    ['リポジトリ', 'このリポジトリでは pnpm を使う'],
    ['リポ', 'このリポジトリでは pnpm を使う'],
    ['ＰＮＰＭ 使う', 'このリポジトリでは pnpm を使う'],
    ['デプ', 'Worker をデプロイする手順'],
    ['マネージャー', 'パッケージマネージャーは bun に変更した'],
    ['レビュー', 'コードレビューの観点を決めた'],
    ['サーバレス', 'サーバーレスで動かす'],
    ['サーバーレス', 'サーバーレスで動かす'],
    ['ベストプラクティス', 'ベストプラクティスに従う'],
  ])('finds the record for the Japanese query %s', async (query, expected) => {
    const { scope, agentId } = agentScope()
    for (const content of documents)
      await write({ scope, kind: 'fact', content, sourceAgentId: agentId })

    const found = await searchMemory(db, { query, scopes: [scope], now: NOW })

    expect(found.map((record) => record.content)).toContain(expected)
  })

  it('searches only the given scopes and counts the returned records as used', async () => {
    const mine = agentScope()
    const other = agentScope()
    const content = 'このリポジトリでは pnpm を使う'
    const id = await write({
      scope: mine.scope,
      kind: 'fact',
      content,
      sourceAgentId: mine.agentId,
    })
    await write({ scope: other.scope, kind: 'fact', content, sourceAgentId: other.agentId })

    const found = await searchMemory(db, { query: 'pnpm', scopes: [mine.scope], now: NOW })

    expect(found.map((record) => record.id)).toEqual([id])
    const used = await findMemoryRecordById(db, id)
    expect(used).toMatchObject({ useCount: 1, lastUsedAt: NOW })
  })

  it('ranks events down with a 30-day half-life, but not facts', async () => {
    const { agentId, scope } = agentScope()
    const day = 24 * 60 * 60 * 1000
    const ranked = [
      { id: `${agentId}-old-fact`, kind: 'fact', importance: 1, age: 60 * day },
      { id: `${agentId}-new-event`, kind: 'event', importance: 0.3, age: 0 },
      { id: `${agentId}-old-event`, kind: 'event', importance: 1, age: 30 * day },
      { id: `${agentId}-older-event`, kind: 'event', importance: 1, age: 60 * day },
    ] as const
    await runBatch(
      db,
      ranked.flatMap((candidate) => [
        insertMemoryRecordStatement(db, {
          id: candidate.id,
          scope,
          kind: candidate.kind,
          content: `rollout ${candidate.id}`,
          searchVersion: SEARCH_VERSION,
          origin: 'remember',
          sourceAgentId: agentId,
          sourceEntryFrom: null,
          sourceEntryTo: null,
          runId: 'ranking',
          importance: candidate.importance,
          required: false,
          overrides: null,
          observedAt: NOW - candidate.age,
          createdAt: NOW,
          updatedAt: NOW,
        }),
        ...termStatements(db, candidate.id, 'rollout'),
      ]),
    )

    const found = await searchMemory(db, { query: 'rollout', scopes: [scope], now: NOW })

    expect(found.map((record) => record.id)).toEqual(ranked.map(({ id }) => id))
  })

  it('falls back to the records with most of the words when none has all of them', async () => {
    const { scope, agentId } = agentScope()
    const save = (content: string) =>
      write({ scope, kind: 'event', content, sourceAgentId: agentId })
    const most = await save('家計簿: 電気代 8,910円')
    const some = await save('家計簿: カフェ 520円')
    await save('柴犬の散歩は朝夕')

    const search = async (query: string) =>
      (await searchMemory(db, { query, scopes: [scope], now: NOW })).map(({ id }) => id)

    expect(await search('家計簿 電気代 記録方法')).toEqual([most, some])
    expect(await search('家計簿 カフェ')).toEqual([some])
    expect(await search('引っ越し 見積もり')).toEqual([])
  })

  it('returns nothing for a query without words', async () => {
    const { scope } = agentScope()
    expect(await searchMemory(db, { query: '、。', scopes: [scope], now: NOW })).toEqual([])
  })
})
