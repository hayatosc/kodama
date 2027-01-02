import { evictDurableObject, runDurableObjectAlarm, runInDurableObject } from 'cloudflare:test'
import { env, exports } from 'cloudflare:workers'
import { afterEach, beforeEach, expect, it, vi } from 'vite-plus/test'
import { requestBody, toolCallResponse, toolOutputs } from '../../testing/model.ts'
import { expireReviewWork, reviewSession } from './session.ts'
import { reviewSessionObjectName } from '../../protocol/object-names.ts'
import { REVIEW_LEASE_MS, type ReviewStep } from '../../protocol.ts'

const head = 'a'.repeat(40)
const base = 'b'.repeat(40)
const begin = {
  op: 'begin',
  ci: 'unit: passed',
  settings: { provider: 'meta', modelId: 'muse-ember-1.1' },
} as const
const path = 'page.ts'
const files = [
  { path, patch: '@@ -1 +1 @@\nL1 -const first = 1\nR1 +const first = 2\n', modified: true },
]
const read = { name: 'read', arguments: { path } }
const excerpt = { text: '1: const first = 2', headPath: path, start: 1, end: 1 }
const finish = {
  name: 'finish',
  arguments: {
    files: [{ file: path, risks: [], untested: '-', text_and_structure: '-' }],
    suspects: Array.from({ length: 6 }, (_, i) => ({
      place: 'page.ts:1',
      failure: `case ${i}`,
      checked: 'page.ts:1',
      outcome: 'prevented',
    })),
  },
}
function fixture(number: number) {
  const key = { repositoryId: '11', number, runId: '42', attempt: '1' }
  const step = async (input: ReviewStep, job = key) => exports.default.reviewStep(job, input)
  const room = () => env.AGENTS.getByName(reviewSessionObjectName(key))
  const workKeys = () =>
    runInDurableObject(room(), (_, ctx) =>
      Array.from(ctx.storage.kv.list({ prefix: 'work:' }), ([name]) => name),
    )
  async function start(job = key, input: Extract<ReviewStep, { op: 'begin' }> = begin) {
    await exports.default.reviewSession({ ...job, op: 'start', head })
    const first = await step(input, job)
    if (first.phase !== 'diff') throw new Error('Expected diff request')
    return first.nonce
  }
  return { step, key, room, workKeys, start }
}
beforeEach(async () => {
  await exports.default.setReviewSettings(begin.settings)
  await exports.default.putCredential({
    requestId: 'review-engine',
    provider: 'meta',
    secret: 'test-meta-credential',
  })
})
afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

it('skips an oversized diff without advancing the last reviewed head or accepting a stale nonce', async () => {
  const { key, start, step, workKeys, room } = fixture(79)
  const session = exports.default
  const earlier = { ...key, runId: '41' }
  await session.reviewSession({ ...earlier, op: 'start', head: base })
  const delivered = ['d'.repeat(64)]
  await session.reviewSession({ ...earlier, op: 'complete', head: base, base, delivered })
  const nonce = await start()
  await expect(step({ op: 'oversized', nonce: 'stale' })).rejects.toThrow('review_step_stale')
  await expect(step({ op: 'oversized', nonce })).resolves.toEqual({ phase: 'publish' })
  await evictDurableObject(room())
  await expect(step({ op: 'diff', nonce, base, files })).rejects.toThrow('review_session_inactive')
  const state = await session.reviewSession({ ...key, op: 'publish' })
  expect(state).toMatchObject({ skipped: 'review_diff_too_large', delivered })
  expect(state.pending).toBeUndefined()
  expect(await workKeys()).toEqual([])
  await session.reviewSession({ ...key, op: 'complete', head, delivered })
  const retry = await session.reviewSession({ ...key, attempt: '2', op: 'start', head })
  expect(retry).toMatchObject({ active: true, lastCompletedHead: base, lastCompletedBase: base })
  expect(retry.skipped).toBeUndefined()
  expect(retry.readyToPublish).toBeUndefined()
})

it('also skips oversized normalized patches before storage and inference', async () => {
  const { key, start, step, workKeys } = fixture(81)
  const request = vi.spyOn(globalThis, 'fetch')
  const nonce = await start()
  const large = { path, modified: true, patch: '界'.repeat(4_000_000) }
  expect(await step({ op: 'diff', nonce, base, files: [large] })).toEqual({ phase: 'publish' })
  expect((await exports.default.reviewSession({ ...key, op: 'publish' })).skipped).toBe(
    'review_diff_too_large',
  )
  expect(await workKeys()).toEqual([])
  expect(request).not.toHaveBeenCalled()
})

it('does not replace an accepted diff with a skip during a lookup', async () => {
  const { start, step } = fixture(80)
  vi.spyOn(globalThis, 'fetch').mockImplementation(async () => toolCallResponse(read))
  const batch = await step({ op: 'diff', nonce: await start(), base, files })
  if (!('commands' in batch)) throw new Error('Expected read')
  await expect(step({ op: 'oversized', nonce: batch.nonce })).rejects.toThrow(
    'review_unexpected_diff',
  )
})

it('replays a server-owned review after eviction without charging for past turns or accepting a second reply', async () => {
  const { step, key, room, workKeys, start } = fixture(19)
  const nonce = await start()
  const finding = {
    path,
    line: 1,
    side: 'RIGHT',
    severity: 'low',
    message: 'The first page skips one record. Start `first` at 1.',
    suggestion: 'const first = 1',
  }
  const requests: string[] = []
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (_url, init) => {
    requests.push(requestBody(init))
    if (requests.length === 1)
      return toolCallResponse(
        { name: 'read', arguments: { path } },
        { name: 'report', arguments: { findings: [finding] } },
        { name: 'finish', arguments: {} },
      )
    const { files, suspects } = finish.arguments
    return toolCallResponse({
      name: 'finish',
      arguments: requests.at(-1)?.includes('second list') ? { files } : { suspects },
    })
  })
  const diff = { op: 'diff', nonce, base, files } as const
  const batch = await step(diff)
  if (!('commands' in batch)) throw new Error('Expected read')
  expect(batch.commands).toEqual([{ name: 'read', args: { path } }])
  expect(requests).toHaveLength(1)
  expect(requests[0]).toContain('unit: passed')
  await expect(step(diff)).rejects.toThrow('review_step_stale')
  await exports.default.setReviewSettings({ provider: 'openai', modelId: 'gpt-4o-mini' })
  await evictDurableObject(room())
  const results: ReviewStep = {
    op: 'results',
    nonce: batch.nonce,
    results: [{ text: '1: const first = 2', headPath: path, start: 1, end: 1 }],
  }
  await expect(step({ op: 'results', nonce: batch.nonce, results: [] })).rejects.toThrow(
    'review_result_count',
  )
  const published = await step(results)
  expect(published).toMatchObject({
    phase: 'publish',
    metrics: {
      turns: 4,
      reusedTurns: 0,
      inputTokens: 20,
      outputTokens: 16,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      files: 1,
      lines: 2,
      costUsd: expect.toSatisfy((cost: number) => Number.isFinite(cost) && cost >= 0),
    },
  })
  expect(requests).toHaveLength(4)
  for (const request of requests.slice(1)) expect(request).toContain('1: const first = 2')
  const checkpoint = await exports.default.reviewSession({ ...key, op: 'publish' })
  expect(checkpoint.settings).toEqual(begin.settings)
  if (published.phase !== 'publish') throw new Error('Expected publish')
  expect(checkpoint.metrics).toEqual(published.metrics)
  expect(checkpoint.pending).toEqual([{ ...finding, id: expect.stringMatching(/^[a-f0-9]{64}$/) }])
  expect(await workKeys()).toEqual([])
  await expect(step(begin)).rejects.toThrow('review_session_inactive')
  expect(await exports.default.listAgents()).toEqual([])
})

it('keeps the OpenCode routing session across eviction and separates parallel review branches', async () => {
  const { step, key, room } = fixture(21)
  const settings = { ...begin.settings, provider: 'opencode-go' }
  await exports.default.setReviewSettings(settings)
  await exports.default.putCredential({
    requestId: 'review-opencode',
    provider: settings.provider,
    secret: 'test-opencode-credential',
  })
  const sessions: (string | null)[] = []
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, init) => {
    sessions.push(new Request(url, init).headers.get('x-opencode-session'))
    return sessions.length === 2
      ? toolCallResponse({ name: 'finish', arguments: {} })
      : toolCallResponse({ name: 'read', arguments: { path } })
  })
  await exports.default.reviewSession({ ...key, op: 'start', head })
  const first = await step({ ...begin, settings })
  if (first.phase !== 'diff') throw new Error('Expected diff request')
  const batch = await step({ op: 'diff', nonce: first.nonce, base, files })
  if (!('commands' in batch)) throw new Error('Expected read')
  await evictDurableObject(room())
  const branches = await step({
    op: 'results',
    nonce: batch.nonce,
    results: [{ text: '1: const first = 2', headPath: path, start: 1, end: 1 }],
  })
  if (!('commands' in branches)) throw new Error('Expected more turns')
  await step({ op: 'results', nonce: branches.nonce, results: [] })
  expect(sessions).toHaveLength(5)
  expect(sessions).not.toContain(null)
  expect(sessions[0]).toBe(sessions[1])
  expect(new Set(sessions).size).toBe(4)
})

it('rejects a begin that matches the live model but not the session', async () => {
  const { step, key } = fixture(22)
  await exports.default.reviewSession({ ...key, op: 'start', head })
  const settings = { provider: 'openai', modelId: 'gpt-4o-mini' }
  await exports.default.setReviewSettings(settings)
  await expect(step({ ...begin, settings })).rejects.toThrow('review_model_mismatch')
  expect(await step(begin)).toMatchObject({ phase: 'diff' })
})

it('recovers the original selection from a pre-rollout cursor before clearing work', async () => {
  const { key, start, room } = fixture(23)
  await start()
  await runInDurableObject(room(), (_, ctx) => {
    const kv = ctx.storage.kv
    const session = kv.get<{ state: { settings?: unknown } }>('review-session')
    if (!session) throw new Error('Missing review session')
    delete session.state.settings
    kv.put('review-session', session)
  })
  await exports.default.setReviewSettings({ provider: 'openai', modelId: 'gpt-4o-mini' })
  const stopped = await exports.default.reviewSession({ ...key, op: 'stop' })
  expect(stopped.settings).toEqual(begin.settings)
  const retry = await exports.default.reviewSession({ ...key, attempt: '2', op: 'start', head })
  expect(retry.settings).toEqual({ provider: 'openai', modelId: 'gpt-4o-mini' })
})

it('rejects prefetch-incompatible replay layouts on continuation and retry', async () => {
  const { step, key, room, start } = fixture(51)
  vi.spyOn(globalThis, 'fetch').mockImplementation(async () => toolCallResponse(read))
  const first = await step({ op: 'diff', nonce: await start(), base, files })
  if (!('commands' in first)) throw new Error('Missing lookup')
  await runInDurableObject(room(), (_, ctx) => {
    const kv = ctx.storage.kv
    const cursor = kv.get<{ layout?: number }>('work:cursor')
    if (!cursor) throw new Error('Missing cursor')
    delete cursor.layout
    kv.put('work:cursor', cursor)
  })
  await expect(step({ op: 'results', nonce: first.nonce, results: [excerpt] })).rejects.toThrow(
    'review_replay_incompatible',
  )
  const retry = { ...key, attempt: '2' }
  expect(await step({ op: 'diff', nonce: await start(retry), base, files }, retry)).toMatchObject({
    metrics: { turns: 1, reusedTurns: 0 },
  })
})

it('discards a checkpoint from a different replay layout before matching the diff', async () => {
  const { key, room, start, step } = fixture(57)
  vi.spyOn(globalThis, 'fetch').mockImplementation(async () => toolCallResponse(read))
  await step({ op: 'diff', nonce: await start(), base, files })
  await exports.default.reviewSession({ ...key, op: 'stop' })
  await runInDurableObject(room(), (_, ctx) => {
    const kv = ctx.storage.kv
    const saved = kv.get<{ layout: number }>('work:checkpoint')
    if (!saved) throw new Error('Missing checkpoint')
    kv.put('work:checkpoint', { ...saved, layout: saved.layout - 1 })
  })
  const retry = { ...key, attempt: '2' }
  expect(await step({ op: 'diff', nonce: await start(retry), base, files }, retry)).toMatchObject({
    metrics: { turns: 1, reusedTurns: 0 },
  })
  expect(fetch).toHaveBeenCalledTimes(2)
})

it('uses fresh CI when resuming a prefetch before the first model turn', async () => {
  const { key, start, step } = fixture(58)
  const twin = { ...files[0], path: 'other.ts' }
  const patches = [...files, { ...twin, modified: true, patch: '@@ -1 +1 @@\nL1 -one\nR1 +two\n' }]
  await step({ op: 'diff', nonce: await start(), base, files: patches })
  await exports.default.reviewSession({ ...key, op: 'stop' })
  const retry = { ...key, attempt: '2' }
  const nonce = await start(retry, { ...begin, ci: 'new failure' })
  const batch = await step({ op: 'diff', nonce, base, files: patches }, retry)
  if (!('commands' in batch)) throw new Error('Expected prefetch')
  vi.spyOn(globalThis, 'fetch').mockImplementation(async () => toolCallResponse(read))
  await step(
    { op: 'results', nonce: batch.nonce, results: [excerpt, { ...excerpt, headPath: twin.path }] },
    retry,
  )
  expect(requestBody(vi.mocked(fetch).mock.calls[0]?.[1])).toContain('new failure')
})

it('never resumes a superseded job or shares a continuation across attempts', async () => {
  const { step, key, workKeys, start } = fixture(20)
  const nonce = await start()
  await expect(step(begin)).rejects.toThrow('review_already_started')
  const retry = { ...key, attempt: '2' }
  await exports.default.reviewSession({ ...retry, op: 'start', head })
  expect(await workKeys()).toEqual([])
  const diff: ReviewStep = { op: 'diff', nonce, base, files: [] }
  await expect(step(diff)).rejects.toThrow('review_session_stale')
  await step(begin, retry)
  await expect(step(diff, retry)).rejects.toThrow('review_step_stale')
  await exports.default.reviewSession({ ...retry, op: 'stop' })
  expect(await workKeys()).toEqual([])
})

it('replays a failed lookup only at its original calls, then shares the successful retry', async () => {
  const { step, start, room } = fixture(56)
  const failed = 'Blob unavailable or too large to read.'
  const bodies: string[] = []
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (_, init) => {
    bodies.push(requestBody(init))
    if (bodies.length === 1) return toolCallResponse(read, read)
    if (bodies.length === 2) return toolCallResponse(read, { name: 'finish', arguments: {} })
    return toolCallResponse(read, finish)
  })
  const first = await step({ op: 'diff', nonce: await start(), base, files, incremental: true })
  if (!('commands' in first)) throw new Error('Expected first lookup')
  expect(first.commands).toHaveLength(1)
  const retry = await step({
    op: 'results',
    nonce: first.nonce,
    results: [{ text: failed, isError: true }],
  })
  if (!('commands' in retry)) throw new Error('Expected retry')
  expect(retry.commands).toEqual(first.commands)
  await evictDurableObject(room())
  const staged = await step({ op: 'results', nonce: retry.nonce, results: [excerpt] })
  expect(staged.phase).toBe('publish')
  for (const body of bodies.slice(2)) {
    expect(body.split(failed)).toHaveLength(3)
    expect(body).toContain(excerpt.text)
  }
})

it('reuses paid turns, lookup results and original context only after a fresh begin and matched diff', async () => {
  const { step, key, room, workKeys, start } = fixture(24)
  const prior = [
    {
      id: 'a'.repeat(64),
      path,
      line: 1,
      state: 'open' as const,
      severity: 'low' as const,
      message: 'Original finding',
    },
  ]
  const requests: string[] = []
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (_url, init) => {
    requests.push(requestBody(init))
    if (requests.length === 1) return toolCallResponse(read)
    if (requests.length === 2)
      return toolCallResponse({ name: 'grep', arguments: { pattern: 'first' } }, finish)
    return toolCallResponse(finish)
  })
  const nonce = await start(key, { ...begin, prior })
  const diff = { op: 'diff', nonce, base, files, incremental: true } as const
  const first = await step(diff)
  if (!('commands' in first)) throw new Error('Expected read')
  const second = await step({ op: 'results', nonce: first.nonce, results: [excerpt] })
  if (!('commands' in second)) throw new Error('Expected grep')
  expect(second.commands).toEqual([{ name: 'grep', args: { pattern: 'first' } }])
  expect((await exports.default.reviewSession({ ...key, op: 'read' })).metrics).toEqual(
    second.metrics,
  )
  await exports.default.reviewSession({ ...key, op: 'stop' })
  await evictDurableObject(room())
  const retry = { ...key, attempt: '2' }
  const fresh = await start(retry, { ...begin, ci: 'different' })
  const results: ReviewStep = {
    op: 'results',
    nonce: second.nonce,
    results: [{ text: 'search result' }],
  }
  await expect(step(results)).rejects.toThrow('review_session_stale')
  await expect(step(results, retry)).rejects.toThrow('review_step_stale')
  const replay = await step({ ...diff, nonce: fresh }, retry)
  if (!('commands' in replay)) throw new Error('Expected resumed grep')
  expect(replay.commands).toEqual(second.commands)
  expect(replay.nonce).not.toBe(second.nonce)
  expect(replay.metrics).toMatchObject({
    turns: 0,
    reusedTurns: 2,
    inputTokens: 0,
    outputTokens: 0,
    costUsd: 0,
  })
  expect(requests).toHaveLength(2)
  const published = await step({ ...results, nonce: replay.nonce }, retry)
  expect(published).toMatchObject({
    phase: 'publish',
    metrics: { turns: 2, reusedTurns: 2, inputTokens: 10, outputTokens: 8 },
  })
  expect(requests).toHaveLength(4)
  for (const body of requests.slice(2)) {
    expect(body).toContain('unit: passed')
    expect(body).toContain('Original finding')
    expect(body).toContain(excerpt.text)
    expect(body).toContain('search result')
  }
  expect(await workKeys()).toEqual([])
})

it('reviews wide diffs with low effort and resumes the next batch after eviction', async () => {
  const { step, start, room } = fixture(201)
  const wide = Array.from({ length: 240 }, (_, index) => ({
    path: `src/${index}.js`,
    patch: `rename from old/${index}.js\nrename to src/${index}.js\n`,
    modified: false,
  }))
  const reviewed: string[] = []
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (_, init) => {
    const body = requestBody(init)
    expect(body).toContain('"effort":"low"')
    if (body.includes(excerpt.text)) {
      reviewed.push(path)
      return toolCallResponse(finish)
    }
    const records = wide
      .filter(({ path }) => body.includes(`rename to ${path}\\n`))
      .map(({ path }) => {
        reviewed.push(path)
        return { file: path, risks: [], untested: '-', text_and_structure: '-' }
      })
    return toolCallResponse({ name: 'finish', arguments: { files: records } })
  })
  const patches = [...wide, ...files]
  const first = await step({ op: 'diff', nonce: await start(), base, files: patches })
  if (!('commands' in first)) throw new Error('Expected another batch')
  expect(first.metrics?.turns).toBe(6)
  expect(first.commands).toEqual([{ name: 'read', args: { path, offset: 1, limit: 48 } }])
  await evictDurableObject(room())
  const last = await step({ op: 'results', nonce: first.nonce, results: [excerpt] })
  expect(last).toMatchObject({ phase: 'publish', metrics: { turns: 7 } })
  expect(reviewed.sort()).toEqual(patches.map(({ path }) => path).sort())
})

it('batches at most 16 distinct commands in call order and replays each duplicate slot across lanes', async () => {
  const { step, start, room } = fixture(25)
  const searches = Array.from({ length: 17 }, (_, i) => ({
    name: 'grep',
    arguments: { pattern: `key${i}`, path },
  }))
  const duplicate = { name: 'grep', arguments: { path, pattern: 'key0' } }
  const requests: string[] = []
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (_url, init) => {
    requests.push(requestBody(init))
    if (requests.length === 1) return toolCallResponse(read, ...searches, duplicate, finish)
    return toolCallResponse(duplicate, read, { name: 'ls', arguments: {} }, finish)
  })
  const first = await step({ op: 'diff', nonce: await start(), base, files })
  if (!('commands' in first)) throw new Error('Expected first batch')
  const commands = [read, ...searches].map(({ name, arguments: args }) => ({ name, args }))
  expect(first.commands).toEqual(commands.slice(0, 16))
  await evictDurableObject(room())
  const outputs = [excerpt, ...searches.map((_, i) => ({ text: `result${i}` }))]
  const rest = await step({ op: 'results', nonce: first.nonce, results: outputs.slice(0, 16) })
  if (!('commands' in rest)) throw new Error('Expected remaining commands')
  expect(rest.commands).toEqual(commands.slice(16))
  expect(requests).toHaveLength(1)
  const shared = await step({ op: 'results', nonce: rest.nonce, results: outputs.slice(16) })
  if (!('commands' in shared)) throw new Error('Expected shared command')
  expect(shared.commands).toEqual([{ name: 'ls', args: {} }])
  expect(requests).toHaveLength(4)
  for (const request of requests.slice(1)) {
    expect(toolOutputs(request).slice(0, 19)).toEqual([
      ...outputs.map(({ text }) => text),
      'result0',
    ])
  }
  expect(
    await step({ op: 'results', nonce: shared.nonce, results: [{ text: 'listing' }] }),
  ).toMatchObject({ phase: 'publish', metrics: { turns: 4, reusedTurns: 0 } })
  expect(requests).toHaveLength(4)
})

it('fences a newer attempt and discards work for changed base, numbered patch, scope, model and head', async () => {
  const { step, key, start, workKeys } = fixture(26)
  const requests = vi
    .spyOn(globalThis, 'fetch')
    .mockImplementation(async () => toolCallResponse(read))
  const changed = files.map((file) => ({ ...file, patch: file.patch.replace('R1', 'R2') }))
  const otherBase = 'c'.repeat(40)
  for (const [i, input] of [
    { base, files },
    { base: otherBase, files },
    { base: otherBase, files: changed },
    { base: otherBase, files: changed, incremental: true },
  ].entries()) {
    const job = { ...key, attempt: String(i + 1) }
    const batch = await step({ op: 'diff', nonce: await start(job), ...input }, job)
    expect(batch).toMatchObject({ metrics: { turns: 1, reusedTurns: 0 } })
    expect(requests).toHaveBeenCalledTimes(i + 1)
  }
  await exports.default.setReviewSettings({ provider: 'openai', modelId: 'gpt-4o-mini' })
  await exports.default.reviewSession({ ...key, attempt: '5', op: 'start', head })
  expect(await workKeys()).toEqual([])
  await exports.default.setReviewSettings(begin.settings)
  const next = { ...key, attempt: '6' }
  await step({ op: 'diff', nonce: await start(next), base, files }, next)
  await exports.default.reviewSession({ ...key, attempt: '7', op: 'start', head: otherBase })
  expect(await workKeys()).toEqual([])
})

async function expectFirstTurn(repo: string, number: number) {
  const row = await env.MANAGEMENT_DB.prepare(
    'SELECT metrics_json FROM review_run_history WHERE repo=? AND pr_number=?',
  )
    .bind(repo, number)
    .first<string>('metrics_json')
  expect(JSON.parse(row ?? 'null')).toMatchObject({
    turns: 1,
    reusedTurns: 0,
    inputTokens: 5,
    outputTokens: 4,
  })
}

it('finalizes a vanished runner, preserves its usage and resumes from the last completed turn', async () => {
  const { step, key, room, start } = fixture(49)
  const pull = { repo: 'org/app', title: 'Offset', base }
  const session = await exports.default.reviewSession({ ...key, op: 'start', head, pull })
  expect(session.inferenceDeadline).toBe(Date.parse(session.startedAt) + 25 * 60_000)
  const nonce = await start()
  vi.spyOn(globalThis, 'fetch').mockImplementation(async () => toolCallResponse(read))
  const first = await step({ op: 'diff', nonce, base, files, incremental: true })
  expect(requestBody(vi.mocked(fetch).mock.calls[0]?.[1])).toContain('"effort":"low"')
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(Date.parse(session.startedAt) + 30 * 60_000)
  expect(await runDurableObjectAlarm(room())).toBe(true)
  expect(await exports.default.reviewSession({ ...key, op: 'read' })).toMatchObject({
    active: false,
    timedOutRepo: pull.repo,
    metrics: { turns: 1 },
  })
  expect(await exports.default.listReviews()).toContainEqual(
    expect.objectContaining({ head, repo: pull.repo, result: { failed: true } }),
  )
  await expectFirstTurn(pull.repo, key.number)
  const retry = { ...key, attempt: '2' }
  await exports.default.reviewSession({ ...retry, op: 'start', head, pull })
  const resumed = await step(
    { op: 'diff', nonce: await start(retry), base, files, incremental: true },
    retry,
  )
  expect(resumed).toMatchObject({ phase: first.phase, metrics: { turns: 0, reusedTurns: 1 } })
  expect(fetch).toHaveBeenCalledTimes(1)
})

it('recovers interrupted failure delivery, but not an acknowledged failure', async () => {
  for (const reported of [false, true]) {
    const { key, room } = fixture(reported ? 53 : 52)
    const pull = { repo: 'org/app', title: 'Offset', base }
    const session = await exports.default.reviewSession({ ...key, op: 'start', head, pull })
    await exports.default.reviewSession({ ...key, op: 'stop' })
    if (reported) await exports.default.reviewSession({ ...key, op: 'stop', reported: true })
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(Date.parse(session.startedAt) + 30 * 60_000)
    expect(await runDurableObjectAlarm(room())).toBe(true)
    expect((await exports.default.reviewSession({ ...key, op: 'read' })).timedOutRepo).toBe(
      reported ? undefined : pull.repo,
    )
    vi.useRealTimers()
  }
})

it('retries a failed watchdog status through the UI binding without resending after success', async () => {
  const { key, room } = fixture(55)
  const pull = { repo: 'org/app', title: 'Offset', base }
  const session = await exports.default.reviewSession({ ...key, op: 'start', head, pull })
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(Date.parse(session.startedAt) + 30 * 60_000)
  const notify = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(new Response(null, { status: 503 }))
    .mockResolvedValue(new Response(null, { status: 200 }))
  const deliver = () =>
    runInDurableObject(room(), (_, ctx) =>
      expireReviewWork(ctx.storage, { ...env, CLI_TOKEN: '', REVIEW_STATUS: { fetch: notify } }),
    )
  await expect(deliver()).rejects.toThrow('review_timeout_status_failed')
  await deliver()
  await deliver()
  expect(notify).toHaveBeenCalledTimes(2)
  const [url, init] = notify.mock.calls[1] ?? []
  expect(url).toBe('https://review-timeout.internal/api/reviewer')
  if (typeof init?.body !== 'string') throw new Error('Missing timeout notification')
  expect(JSON.parse(init.body)).toEqual(key)
  expect((await exports.default.reviewSession({ ...key, op: 'read' })).timedOutRepo).toBe(pull.repo)
})

it('schedules checkpoint cleanup even if the runner acknowledges failure during notification', async () => {
  const { key, room, start, step, workKeys } = fixture(59)
  const pull = { repo: 'org/app', title: 'Offset', base }
  const session = await exports.default.reviewSession({ ...key, op: 'start', head, pull })
  vi.spyOn(globalThis, 'fetch').mockImplementation(async () => toolCallResponse(read))
  await step({ op: 'diff', nonce: await start(), base, files })
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(Date.parse(session.startedAt) + 30 * 60_000)
  await runInDurableObject(room(), async (_, { storage }) => {
    await storage.deleteAlarm()
    await expireReviewWork(storage, {
      ...env,
      CLI_TOKEN: '',
      REVIEW_STATUS: {
        async fetch() {
          reviewSession(storage.kv, { ...key, op: 'stop', reported: true })
          return new Response(null)
        },
      },
    })
  })
  expect(await workKeys()).toContain('work:checkpoint')
  vi.setSystemTime(Date.now() + REVIEW_LEASE_MS)
  expect(await runDurableObjectAlarm(room())).toBe(true)
  expect(await workKeys()).toEqual([])
})

it('persists usage when a new attempt takes over after the first turn', async () => {
  const { key, start, step } = fixture(54)
  const pull = { repo: 'org/app', title: 'Offset', base }
  await exports.default.reviewSession({ ...key, op: 'start', head, pull })
  vi.spyOn(globalThis, 'fetch').mockImplementation(async () => toolCallResponse(read))
  await step({ op: 'diff', nonce: await start(), base, files })
  await exports.default.reviewSession({ ...key, attempt: '2', op: 'start', head, pull })
  await expectFirstTurn(pull.repo, key.number)
})

it('publishes all reports if the optional overlap check fails', async () => {
  const { step, start, key } = fixture(50)
  const messages = [
    'The sidebar steals focus from visible controls.',
    'The sidebar can steal focus from visible controls.',
  ]
  const reports = messages.map((message) => ({
    path,
    line: 1,
    side: 'RIGHT',
    severity: 'low',
    message,
  }))
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (_url, init) => {
    const body = requestBody(init)
    if (body.includes('Identify exact semantic duplicates'))
      return new Response(null, { status: 400 })
    if (body.includes('Your findings are kept.')) return toolCallResponse(finish)
    return toolCallResponse(
      read,
      { name: 'report', arguments: { findings: reports } },
      { name: 'finish', arguments: {} },
    )
  })
  let result = await step({ op: 'diff', nonce: await start(), base, files, incremental: true })
  for (let i = 0; i < 4 && 'commands' in result; i++)
    result = await step({
      op: 'results',
      nonce: result.nonce,
      results: result.commands.map(() => excerpt),
    })
  expect(result).toMatchObject({ phase: 'publish', metrics: { turns: 3 } })
  expect(fetch).toHaveBeenCalledTimes(4)
  expect((await exports.default.reviewSession({ ...key, op: 'publish' })).pending).toMatchObject(
    reports,
  )
})

it('expires stopped checkpoints at their lease even after an early alarm', async () => {
  const { step, key, room, workKeys, start } = fixture(27)
  vi.spyOn(globalThis, 'fetch').mockImplementation(async () => toolCallResponse(read))
  const first = await step({ op: 'diff', nonce: await start(), base, files })
  await exports.default.reviewSession({ ...key, op: 'stop' })
  expect(await runDurableObjectAlarm(room())).toBe(true)
  expect(await workKeys()).not.toEqual([])
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(Date.now() + REVIEW_LEASE_MS)
  expect(await runDurableObjectAlarm(room())).toBe(true)
  expect(await workKeys()).toEqual([])
  const retry = { ...key, attempt: '2' }
  const again = await step({ op: 'diff', nonce: await start(retry), base, files }, retry)
  expect(again).toMatchObject({ metrics: { turns: 1, reusedTurns: 0 } })
  expect(again).not.toEqual(first)
})

it('does not retain a deterministic coverage failure for subsequent attempts', async () => {
  const { step, key, start, workKeys } = fixture(28)
  vi.spyOn(globalThis, 'fetch').mockImplementation(async () => toolCallResponse(finish))
  let result = await step({ op: 'diff', nonce: await start(), base, files })
  if (!('commands' in result)) throw new Error('Expected coverage retry')
  result = await step({ op: 'results', nonce: result.nonce, results: [] })
  if (!('commands' in result)) throw new Error('Expected final retry')
  await expect(step({ op: 'results', nonce: result.nonce, results: [] })).rejects.toThrow(
    'missing coverage',
  )
  expect(await workKeys()).toEqual([])
  expect((await exports.default.reviewSession({ ...key, op: 'read' })).metrics).toMatchObject({
    turns: 3,
  })
})

it.each(['stop', 'supersede'])(
  'charges a late reply only to its own attempt after %s',
  async (op) => {
    const { step, key, start } = fixture(op === 'stop' ? 129 : 29)
    const pull = { repo: 'org/app', title: 'Offset', base }
    const original = await exports.default.reviewSession({ ...key, op: 'start', head, pull })
    const started = Promise.withResolvers<void>()
    const release = Promise.withResolvers<void>()
    const requests = vi
      .spyOn(globalThis, 'fetch')
      .mockImplementationOnce(async () => toolCallResponse(read))
      .mockImplementationOnce(async () => {
        started.resolve()
        await release.promise
        return toolCallResponse({ name: 'ls', arguments: { path: 'obsolete' } })
      })
      .mockImplementation(async () => toolCallResponse({ name: 'ls', arguments: {} }))
    const first = await step({ op: 'diff', nonce: await start(), base, files })
    if (!('commands' in first)) throw new Error('Expected read')
    const pending = step({ op: 'results', nonce: first.nonce, results: [excerpt] })
    await started.promise
    const latest = { ...key, runId: '43' }
    async function resume() {
      await exports.default.reviewSession({ ...latest, op: 'start', head, pull })
      const resumed = await step({ op: 'diff', nonce: await start(latest), base, files }, latest)
      expect(resumed).toMatchObject({
        commands: [{ name: 'ls', args: {} }],
        metrics: { turns: 1, reusedTurns: 1 },
      })
    }
    try {
      if (op === 'stop') await exports.default.reviewSession({ ...key, op: 'stop' })
      else await resume()
    } finally {
      release.resolve()
    }
    await expect(pending).rejects.toThrow(
      op === 'stop' ? 'review_session_inactive' : 'review_session_stale',
    )
    if (op === 'stop') {
      expect(await exports.default.listReviews()).not.toContainEqual(
        expect.objectContaining({ repo: pull.repo, number: key.number }),
      )
      await resume()
    }
    expect((await exports.default.reviewSession({ ...latest, op: 'read' })).metrics).toMatchObject({
      turns: 1,
      reusedTurns: 1,
      inputTokens: 5,
      outputTokens: 4,
    })
    const next = { ...latest, attempt: '2' }
    const replay = await step({ op: 'diff', nonce: await start(next), base, files }, next)
    expect(replay).toMatchObject({
      commands: [{ name: 'ls', args: {} }],
      metrics: { turns: 0, reusedTurns: 2 },
    })
    expect(requests).toHaveBeenCalledTimes(3)
    const { results } = await env.MANAGEMENT_DB.prepare(
      `SELECT summary_json, metrics_json FROM review_run_history
       WHERE repo=? AND pr_number=? ORDER BY started_at`,
    )
      .bind(pull.repo, key.number)
      .all<{ summary_json: string; metrics_json: string }>()
    expect(
      results.map(({ summary_json, metrics_json }) => ({
        summary: JSON.parse(summary_json),
        metrics: JSON.parse(metrics_json),
      })),
    ).toMatchObject([
      {
        summary: { startedAt: original.startedAt, result: { failed: true } },
        metrics: { turns: 2, reusedTurns: 0, inputTokens: 10, outputTokens: 8 },
      },
      { metrics: { turns: 1, reusedTurns: 1, inputTokens: 5, outputTokens: 4 } },
    ])
  },
)
