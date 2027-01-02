import { evictDurableObject, runDurableObjectAlarm, runInDurableObject } from 'cloudflare:test'
import { env, exports } from 'cloudflare:workers'
import { expect, it, vi } from 'vite-plus/test'
import { REVIEW_LEASE_MS, type ReviewSessionRequest } from '../../protocol.ts'
import { reviewSessionObjectName } from '../../protocol/object-names.ts'

const key = { repositoryId: '100', number: 42, runId: '9007199254740992', attempt: '9' }
const start = { ...key, op: 'start', head: '75f102a' } as const

async function session(request: ReviewSessionRequest) {
  return exports.default.reviewSession(request)
}

it('persists completed heads across eviction and keeps each repository and PR independent', async () => {
  const first = await session(start)
  expect(first).toEqual({
    settings: await exports.default.reviewSettings(),
    startedAt: new Date(first.startedAt).toISOString(),
    head: start.head,
    active: true,
  })
  expect(await session(start)).toEqual(first)
  for (const op of ['start', 'complete'] as const) {
    await expect(session({ ...key, op, head: 'other' })).rejects.toThrow(
      'review_session_head_mismatch',
    )
  }
  const done = { ...first, active: false, lastCompletedHead: start.head }
  expect(await session({ ...start, op: 'complete' })).toEqual(done)
  await expect(session({ ...key, op: 'stop' })).rejects.toThrow('review_session_inactive')
  await evictDurableObject(env.AGENTS.getByName(reviewSessionObjectName(key)))
  expect(await session(start)).toEqual(done)
  expect(await session({ ...start, op: 'complete' })).toEqual(done)
  for (const other of [{ repositoryId: '101' }, { number: 43 }]) {
    expect(await session({ ...start, ...other })).not.toHaveProperty('lastCompletedHead')
  }
  const next = { ...start, runId: '9007199254740993', head: 'ef0b113' }
  expect(await session(next)).toMatchObject({ active: true, lastCompletedHead: start.head })
  const stopped = await session({ ...key, runId: next.runId, op: 'stop' })
  expect(stopped).toMatchObject({ active: false, lastCompletedHead: start.head })
  expect(await session(next)).toEqual(stopped)
  await expect(session({ ...next, op: 'complete' })).rejects.toThrow('review_session_inactive')
  expect(await session({ ...next, attempt: '10' })).toMatchObject({
    active: true,
    lastCompletedHead: start.head,
  })
})

it('replays the exact publication after a failed attempt and fences the next commit', async () => {
  const scope = { ...key, number: 47 }
  const request = { ...scope, head: start.head, op: 'start' as const }
  const finding = {
    id: 'a'.repeat(64),
    line: 1,
    path: 'a.ts',
    side: 'RIGHT' as const,
    severity: 'low' as const,
    message: 'Keep this',
    suggestion: '  return value',
  }
  const { settings } = await session(request)
  const changed = { provider: 'openai', modelId: 'gpt-4o-mini' }
  await exports.default.setReviewSettings(changed)
  expect((await session({ ...scope, op: 'read' })).settings).toEqual(settings)
  const metrics = {
    turns: 2,
    inputTokens: 500,
    outputTokens: 100,
    cacheReadTokens: 20,
    cacheWriteTokens: 30,
    costUsd: 0.01,
    files: 1,
    lines: 9,
    reusedTurns: 1,
  }
  const publish = { ...scope, op: 'publish' as const, findings: [finding] }
  await expect(session({ ...publish, metrics: { ...metrics, turns: -1 } })).rejects.toThrow()
  const partial = { ...metrics, turns: 1 }
  expect((await session({ ...scope, op: 'publish', metrics: partial })).metrics).toEqual(partial)
  expect(await session({ ...publish, metrics })).toMatchObject({ pending: [finding], metrics })
  await session({ ...scope, op: 'stop' })
  const retry = { ...scope, attempt: '10' }
  expect(await session({ ...request, ...retry })).toMatchObject({ readyToPublish: true, settings })
  const replay = await session({ ...retry, op: 'publish', findings: [] })
  expect(replay.pending).toEqual([finding])
  expect(replay.metrics).toBeUndefined()
  await session({ ...retry, op: 'publish', findings: [], metrics: partial })
  expect(await session({ ...retry, op: 'publish' })).toMatchObject({
    pending: [finding],
    metrics: partial,
  })
  const base = 'd'.repeat(40)
  const complete = { ...retry, op: 'complete' as const, head: start.head, delivered: [finding.id] }
  await expect(session({ ...complete, base: 'invalid' })).rejects.toThrow()
  await session({ ...complete, base })
  const reply = { ...request, runId: '9007199254740993' }
  expect(await session(reply)).toMatchObject({
    lastCompletedHead: start.head,
    lastCompletedBase: base,
    settings,
  })
  expect(await session({ ...reply, op: 'complete', base: 'e'.repeat(40) })).toMatchObject({
    lastCompletedBase: base,
  })
  const next = { ...scope, runId: '9007199254740994' }
  const fresh = await session({ ...next, op: 'start', head: 'abc' })
  expect(fresh.readyToPublish).toBeUndefined()
  expect(fresh.metrics).toBeUndefined()
  expect(fresh.lastCompletedBase).toBe(base)
  expect(fresh.settings).toEqual(changed)
  const result = await session({ ...next, op: 'publish' })
  expect(result.pending).toBeUndefined()
  expect(result.delivered).toEqual([finding.id])
  expect(await session({ ...next, op: 'complete', head: 'abc' })).not.toHaveProperty(
    'lastCompletedBase',
  )
})

it('discards a publication without a known base when a pull is supplied', async () => {
  const pull = { repo: 'org/app', title: 'Offset', base: 'a'.repeat(40) }
  for (const attempt of [key.attempt, '10']) {
    const scope = { ...key, number: 50 + Number(attempt) }
    await session({ ...start, ...scope })
    await session({ ...scope, op: 'publish', findings: [] })
    const next = await session({ ...start, ...scope, attempt, pull })
    expect(next.readyToPublish).toBeUndefined()
    expect((await session({ ...scope, attempt, op: 'publish' })).pending).toBeUndefined()
  }
})

it('schedules a lease before begin and watches a pull first supplied after expiry', async () => {
  const scope = { ...key, number: 49 }
  const room = env.AGENTS.getByName(reviewSessionObjectName(scope))
  const pull = { repo: 'org/app', title: 'Offset', base: 'a'.repeat(40) }
  vi.useFakeTimers({ toFake: ['Date'] })
  try {
    await session({ ...start, ...scope })
    expect(await runInDurableObject(room, (_, ctx) => ctx.storage.getAlarm())).toBe(
      Date.now() + REVIEW_LEASE_MS,
    )
    vi.setSystemTime(Date.now() + REVIEW_LEASE_MS)
    expect(await runDurableObjectAlarm(room)).toBe(true)
    expect((await session({ ...start, ...scope, pull })).active).toBe(false)
    expect(await runDurableObjectAlarm(room)).toBe(true)
    expect((await session({ ...scope, op: 'read' })).timedOutRepo).toBe(pull.repo)
  } finally {
    vi.useRealTimers()
  }
})

it('keeps pending comments without unusable suggestions and still rejects invalid anchors', async () => {
  const scope = { ...key, number: 48 }
  const publish = { ...scope, op: 'publish' as const }
  const comment = {
    id: 'b'.repeat(64),
    line: 1,
    path: 'a.ts',
    side: 'RIGHT' as const,
    severity: 'medium' as const,
    message: 'Wrong value',
  }
  await session({ ...start, ...scope })
  await expect(session({ ...publish, findings: [{ ...comment, line: 0 }] })).rejects.toThrow()
  const left = { ...comment, id: 'c'.repeat(64), side: 'LEFT' as const }
  const result = await session({
    ...publish,
    findings: [
      { ...comment, suggestion: 'return value\nreturn other' },
      { ...left, suggestion: 'return value' },
    ],
  })
  expect(result.pending).toStrictEqual([comment, left])
})

it('orders numeric attempts and run IDs without precision loss and fences every stale operation', async () => {
  const first = { ...start, number: 44 }
  const retry = { ...first, attempt: '10' }
  const latest = { ...first, runId: '9007199254740993', attempt: '1', head: 'e24dc01' }
  vi.useFakeTimers({ toFake: ['Date'] })
  try {
    const initial = await session(first)
    const second = await session(retry)
    expect(Date.parse(second.startedAt)).toBe(Date.parse(initial.startedAt) + 1)
    await expect(session(first)).rejects.toThrow('review_session_stale')
    const current = await session(latest)
    expect(Date.parse(current.startedAt)).toBe(Date.parse(second.startedAt) + 1)
    const stale = { ...key, number: first.number, attempt: '11' }
    for (const op of ['start', 'complete'] as const) {
      await expect(session({ ...stale, op, head: first.head })).rejects.toThrow(
        'review_session_stale',
      )
    }
    for (const op of ['read', 'stop'] as const) {
      await expect(session({ ...stale, op })).rejects.toThrow('review_session_stale')
    }
    expect(await session(latest)).toEqual(current)
  } finally {
    vi.useRealTimers()
  }
})

it('renews the lease on reads but never reactivates a run after 45 idle minutes', async () => {
  const scope = { ...key, number: 45 }
  const request = { ...start, ...scope }
  const minute = 60_000
  vi.useFakeTimers({ toFake: ['Date'] })
  try {
    const initial = await session(request)
    vi.setSystemTime(Date.now() + 44 * minute)
    expect(await session({ ...scope, op: 'read' })).toEqual(initial)
    vi.setSystemTime(Date.now() + 2 * minute)
    expect(await session({ ...scope, op: 'read' })).toEqual(initial)
    vi.setSystemTime(Date.now() + 45 * minute)
    await expect(session({ ...request, op: 'complete' })).rejects.toThrow('review_session_inactive')
    expect(await session(request)).toEqual({ ...initial, active: false })
  } finally {
    vi.useRealTimers()
  }
})

it('rejects malformed scopes and non-start operations before a session exists', async () => {
  const scope = { ...key, number: 46 }
  for (const invalid of [
    { repositoryId: '1:2' },
    { number: 1.5 },
    { runId: '0' },
    { attempt: '01' },
    { head: ' ' },
  ]) {
    await expect(session({ ...start, ...scope, ...invalid })).rejects.toThrow()
  }
  await expect(session({ ...scope, op: 'read' })).rejects.toThrow('review_session_stale')
})
