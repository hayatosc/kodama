import { env } from 'cloudflare:workers'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vite-plus/test'
import { mockModel, say } from '../../testing/conversation.ts'
import { db } from '../../testing/memory.ts'
import type { ToolCall } from '../../testing/model.ts'
import { toolCallResponse } from '../../testing/model.ts'
import { catalogSegment } from '../store/archive.repository.ts'
import { searchHistory } from './history.ts'
import { buildSegment, exportSegment, segmentId, segmentPrefix } from './segment.ts'
import { newAgentId, seedOnce } from '../../testing/management.ts'

beforeAll(seedOnce)

afterEach(() => vi.restoreAllMocks())

async function archiveChunks(
  agentId: string,
  first: number,
  times: number[],
  term: string | string[] = 'needle',
) {
  const rows = times.map((at, index) => ({
    id: first + index,
    record: JSON.stringify({
      id: first + index,
      kind: 'pi.user',
      model: [
        {
          role: 'user',
          content: `${typeof term === 'string' ? term : term[index]} ${'x'.repeat(2_000)}`,
          timestamp: at,
        },
      ],
    }),
  }))
  const last = first + times.length - 1
  const files = await buildSegment(agentId, rows, 1_000)
  const prefix = segmentPrefix(agentId, first, last)
  await exportSegment(env.ARCHIVE, prefix, files)
  await catalogSegment(db, {
    id: segmentId(agentId, first, last),
    agentId,
    firstEntry: first,
    lastEntry: last,
    entryCount: rows.length,
    r2Prefix: prefix,
    sha256: files.manifest.sha256,
    bytes: files.manifest.bytes,
    firstAt: files.manifest.firstAt,
    lastAt: files.manifest.lastAt,
    createdAt: 1_000,
  })
}

describe('archive pagination', () => {
  it('finds old text after an untimed reset even in a legacy catalog row', async () => {
    const agentId = await newAgentId()
    const rows = [
      { id: 1, record: JSON.stringify({ id: 1, kind: 'pi.reset' }) },
      {
        id: 2,
        record: JSON.stringify({
          id: 2,
          kind: 'pi.user',
          model: [{ role: 'user', content: 'needle', timestamp: 100 }],
        }),
      },
    ]
    const files = await buildSegment(agentId, rows, 1000)
    const prefix = segmentPrefix(agentId, 1, 2)
    await exportSegment(env.ARCHIVE, prefix, files)
    await catalogSegment(db, {
      id: segmentId(agentId, 1, 2),
      agentId,
      firstEntry: 1,
      lastEntry: 2,
      entryCount: 2,
      r2Prefix: prefix,
      sha256: files.manifest.sha256,
      bytes: files.manifest.bytes,
      firstAt: 1000,
      lastAt: 100,
      createdAt: 1001,
    })
    expect(await searchHistory(db, env.ARCHIVE, agentId, 'needle', { before: 500 })).toMatchObject({
      complete: true,
      searchedBefore: 100,
      hits: [{ at: 100, firstEntry: 2 }],
    })
    expect(files.manifest).toMatchObject({ firstAt: 100, lastAt: 100 })
  })

  it('includes late matches in bounded excerpts of oversized archive entries', async () => {
    const agentId = await newAgentId()
    const tail = 'ＥＶＩＤＥＮＣＥ deployment サーバー 1'
    await archiveChunks(agentId, 1, [100], `${'filler '.repeat(800)}${tail}`)
    for (const query of ['evidence', 'deploy', 'サーバ', '1', 'evidence deployment']) {
      const result = await searchHistory(db, env.ARCHIVE, agentId, query)
      expect(result).toMatchObject({ complete: true, hits: [{ firstEntry: 1, lastEntry: 1 }] })
      expect(result.hits[0]?.text).toContain(tail)
      expect(result.hits[0]?.text.length).toBeLessThanOrEqual(4_000)
    }
  })

  it.each([
    ['end', `ＮＥＥＤＬＥ ${'😀'.repeat(2_100)}`],
    ['start and end', `${'😀'.repeat(2_100)}  ＮＥＥＤＬＥ  ${'😀'.repeat(2_100)}`],
  ])('keeps whole surrogate pairs at the %s of an excerpt', async (_, content) => {
    const agentId = await newAgentId()
    await archiveChunks(agentId, 1, [100], content)
    const { hits } = await searchHistory(db, env.ARCHIVE, agentId, 'needle')
    const text = hits[0]?.text
    expect(text).toContain('ＮＥＥＤＬＥ')
    expect(text?.isWellFormed()).toBe(true)
    expect(`user: ${content}`).toContain(text)
    expect(text?.length).toBeLessThanOrEqual(4_000)
  })

  it('shows separated matches that fit only between the fixed window boundaries', async () => {
    const agentId = await newAgentId()
    const content = `${'ﬃ '.repeat(945)}ＥＶＩＤＥＮＣＥ ${'z '.repeat(1_100)}サーバー deployment`
    await archiveChunks(agentId, 1, [100], content)
    for (const query of ['evidence サーバ', 'evid deploy']) {
      const { hits } = await searchHistory(db, env.ARCHIVE, agentId, query)
      expect(hits).toHaveLength(1)
      expect(hits[0]?.text).toContain('ＥＶＩＤＥＮＣＥ')
      expect(hits[0]?.text).toContain(query === 'evid deploy' ? 'deployment' : 'サーバー')
      expect(hits[0]?.text.length).toBeLessThanOrEqual(4_000)
    }
  })

  it.each([
    ['deployment', 'dep', 'dep', 3_990],
    ['ﬃeldwork', 'ffiel', 'ﬃel', 3_992],
    ['a\u0315\u0300bc', 'à', 'a\u0315\u0300', 3_992],
    ['a\u0315\u0300\u0315bc', 'à\u0315', 'a\u0315\u0300', 3_992],
    ['ｻｰﾊﾞｰﾓﾃﾞﾙ', 'サバモ', 'ｻｰﾊﾞｰﾓ', 3_989],
  ] as const)(
    'fits the original span of a prefix of %s at the excerpt boundary',
    async (word, query, matched, gap) => {
      const agentId = await newAgentId()
      await archiveChunks(agentId, 1, [100], `alpha${' '.repeat(gap)}${word}`)
      const { hits } = await searchHistory(db, env.ARCHIVE, agentId, `alpha ${query}`)
      expect(hits).toHaveLength(1)
      expect(hits[0]?.text).toContain(`alpha${' '.repeat(gap)}${matched}`)
      expect(hits[0]?.text.length).toBeLessThanOrEqual(4_000)
    },
  )

  it('falls back to a prefix when the only exact match is outside the time bound', async () => {
    const agentId = await newAgentId()
    await archiveChunks(agentId, 1, [100, 200], ['deployment', 'deploy'])
    expect(
      (await searchHistory(db, env.ARCHIVE, agentId, 'deploy')).hits.map((hit) => hit.at),
    ).toEqual([200])
    expect(
      (await searchHistory(db, env.ARCHIVE, agentId, 'deploy', { before: 150 })).hits.map(
        (hit) => hit.at,
      ),
    ).toEqual([100])
  })

  it('finds most of the words, across pages, when no message has all of them', async () => {
    const agentId = await newAgentId()
    await archiveChunks(
      agentId,
      1,
      [100, 200, 300],
      ['alpha beta gamma', 'alpha', 'beta gamma delta'],
    )
    const query = 'alpha beta gamma missing'
    const first = await searchHistory(db, env.ARCHIVE, agentId, query, { limit: 1 })
    expect(first.hits.map(({ firstEntry }) => firstEntry)).toEqual([3])
    const next = await searchHistory(db, env.ARCHIVE, agentId, query, { cursor: first.nextCursor })
    expect(next.hits.map(({ firstEntry }) => firstEntry)).toEqual([1])
    expect(next.complete).toBe(true)
  })

  it('continues inside a segment after five hits', async () => {
    const agentId = await newAgentId()
    await archiveChunks(agentId, 1, [1_000, 2_000, 3_000, 4_000, 5_000, 6_000])
    const first = await searchHistory(db, env.ARCHIVE, agentId, 'needle')
    expect(first.hits.map((hit) => hit.firstEntry)).toEqual([6, 5, 4, 3, 2])
    expect(first.complete).toBe(false)
    expect(first.nextCursor).toEqual(expect.any(String))
    const next = await searchHistory(db, env.ARCHIVE, agentId, 'needle', {
      cursor: first.nextCursor,
    })
    expect(next.hits.map((hit) => hit.firstEntry)).toEqual([1])
    expect(next.complete).toBe(true)
    expect(next.nextCursor).toBeUndefined()
  })

  it('pages nonmonotonic chunk times newest first, breaking ties by descending entry ID', async () => {
    const agentId = await newAgentId()
    await archiveChunks(agentId, 1, [200, 100, 200, 300])
    let cursor: string | undefined
    for (const [index, entry] of [3, 1, 2].entries()) {
      const page = await searchHistory(db, env.ARCHIVE, agentId, 'needle', {
        cursor,
        limit: 1,
        ...(index === 0 && { before: 300 }),
      })
      expect(page.hits.map((hit) => hit.firstEntry)).toEqual([entry])
      expect(page.complete).toBe(index === 2)
      cursor = page.nextCursor
    }
    expect(cursor).toBeUndefined()
  })

  it('keeps the remaining entry-ID range of a legacy in-segment cursor across pages', async () => {
    const agentId = await newAgentId()
    await archiveChunks(agentId, 1, [200, 100, 150])
    const cursor = btoa(JSON.stringify({ lastAt: 200, lastEntry: 3, nextEntry: 2 }))
    const first = await searchHistory(db, env.ARCHIVE, agentId, 'needle', { cursor, limit: 1 })
    expect(first.hits.map((hit) => hit.firstEntry)).toEqual([1])
    expect(first.complete).toBe(false)
    const next = await searchHistory(db, env.ARCHIVE, agentId, 'needle', {
      cursor: first.nextCursor,
    })
    expect(next.hits.map((hit) => hit.firstEntry)).toEqual([2])
    expect(next.complete).toBe(true)
  })

  it('applies a time bound inside a segment and carries it through continuation', async () => {
    const agentId = await newAgentId()
    await archiveChunks(agentId, 1, [1_000, 2_000, 3_000, 4_000, 5_000, 6_000])
    const first = await searchHistory(db, env.ARCHIVE, agentId, 'needle', {
      before: 4_000,
      limit: 2,
    })
    expect(first.hits.map((hit) => hit.firstEntry)).toEqual([3, 2])
    expect(first.nextCursor).toEqual(expect.any(String))
    const next = await searchHistory(db, env.ARCHIVE, agentId, 'needle', {
      cursor: first.nextCursor,
      limit: 2,
    })
    expect(next.hits.map((hit) => hit.firstEntry)).toEqual([1])
    expect(next.complete).toBe(true)
  })

  it('uses entry IDs to page equal timestamps across segments without skips or duplicates', async () => {
    const agentId = await newAgentId()
    for (const first of [1, 4, 7]) await archiveChunks(agentId, first, [1_000, 1_000, 1_000])
    const hits: number[] = []
    let cursor: string | undefined
    let complete = false
    for (let page = 0; page < 10 && !complete; page++) {
      const found = await searchHistory(db, env.ARCHIVE, agentId, 'needle', { cursor, limit: 2 })
      hits.push(...found.hits.map((hit) => hit.firstEntry))
      cursor = found.nextCursor
      complete = found.complete
    }
    expect(hits).toEqual([9, 8, 7, 6, 5, 4, 3, 2, 1])
    expect(complete).toBe(true)
  })

  it('counts the UTF-8 index bytes before reading the next segment', async () => {
    const agentId = await newAgentId()
    for (const first of [1, 2]) await archiveChunks(agentId, first, [1_000], '記憶')
    const index = await env.ARCHIVE.get(`${segmentPrefix(agentId, 2, 2)}.index.json`)
    if (!index) throw new Error('Missing index')
    expect((await index.text()).length).toBeLessThan(index.size)
    const first = await searchHistory(db, env.ARCHIVE, agentId, 'absent', {
      budgetBytes: index.size,
    })
    expect(first).toMatchObject({ hits: [], complete: false, nextCursor: expect.any(String) })
    const next = await searchHistory(db, env.ARCHIVE, agentId, 'absent', {
      cursor: first.nextCursor,
      budgetBytes: 1,
    })
    expect(next).toMatchObject({ hits: [], complete: true })
  })

  it('continues past a full catalog page even when every segment has the same time', async () => {
    const agentId = await newAgentId()
    for (let entry = 1; entry <= 101; entry++) {
      await catalogSegment(db, {
        id: segmentId(agentId, entry, entry),
        agentId,
        firstEntry: entry,
        lastEntry: entry,
        entryCount: 1,
        r2Prefix: segmentPrefix(agentId, entry, entry),
        sha256: 'missing-index',
        bytes: 0,
        firstAt: 1_000,
        lastAt: 1_000,
        createdAt: 1_000,
      })
    }
    const first = await searchHistory(db, env.ARCHIVE, agentId, 'absent')
    expect(first).toMatchObject({ hits: [], complete: false, nextCursor: expect.any(String) })
    const next = await searchHistory(db, env.ARCHIVE, agentId, 'absent', {
      cursor: first.nextCursor,
    })
    expect(next).toMatchObject({ hits: [], complete: true, nextCursor: undefined })
  })

  it('rejects malformed cursors and changes to their time bound', async () => {
    const agentId = await newAgentId()
    for (const cursor of ['not-a-cursor', btoa('{}'), btoa('{"lastAt":1,"lastEntry":-1}')]) {
      await expect(searchHistory(db, env.ARCHIVE, agentId, 'needle', { cursor })).rejects.toThrow(
        'Invalid history search cursor',
      )
    }
    await archiveChunks(agentId, 1, [1_000, 2_000])
    const first = await searchHistory(db, env.ARCHIVE, agentId, 'needle', {
      before: 3_000,
      limit: 1,
    })
    await expect(
      searchHistory(db, env.ARCHIVE, agentId, 'needle', {
        cursor: first.nextCursor,
        before: 2_000,
      }),
    ).rejects.toThrow('keeps its original before bound')
  })

  it('marks a page complete when its last allowed hit exhausts the archive', async () => {
    const agentId = await newAgentId()
    await archiveChunks(agentId, 1, [1_000, 2_000])
    const found = await searchHistory(db, env.ARCHIVE, agentId, 'needle', { limit: 2 })
    expect(found.hits.map((hit) => hit.firstEntry)).toEqual([2, 1])
    expect(found).toMatchObject({ complete: true, nextCursor: undefined })
  })

  it('offers and accepts an opaque continuation through the working agent tool', async () => {
    const agentId = await newAgentId()
    await archiveChunks(agentId, 1, [1_000, 2_000, 3_000, 4_000, 5_000, 6_000])
    let pending: ToolCall | undefined = { name: 'history_search', arguments: { query: 'needle' } }
    const bodies = mockModel({
      usage: () => 5,
      answer: () => {
        const call = pending
        pending = undefined
        return call === undefined ? undefined : toolCallResponse(call)
      },
    })
    await say(agentId, 'history-first', 'Search needle')
    expect(bodies.at(-1)).toContain('pass cursor=')
    expect(bodies.at(-1)).not.toContain('Entries #1-#1')
    const first = await searchHistory(db, env.ARCHIVE, agentId, 'needle')
    pending = {
      name: 'history_search',
      arguments: { query: 'needle', cursor: first.nextCursor },
    }
    await say(agentId, 'history-next', 'Continue searching')
    expect(bodies.at(-1)).toContain('Entries #1-#1')
  })
})
