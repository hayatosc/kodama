import { evictDurableObject, runInDurableObject } from 'cloudflare:test'
import { env, exports } from 'cloudflare:workers'
import { afterEach, beforeEach, expect, it, vi } from 'vite-plus/test'
import { requestBody, toolCallResponse } from '../../testing/model.ts'
import { reviewSessionObjectName } from '../review-session.ts'
import type { ReviewStep } from '../../protocol.ts'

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
function fixture(number: number) {
  const key = { repositoryId: '11', number, runId: '42', attempt: '1' }
  const step = async (input: ReviewStep, job = key) => exports.default.reviewStep(job, input)
  const room = () => env.AGENTS.getByName(reviewSessionObjectName(key))
  const workKeys = () =>
    runInDurableObject(room(), (_, ctx) =>
      Array.from(ctx.storage.kv.list({ prefix: 'work:' }), ([name]) => name),
    )
  async function start() {
    await exports.default.reviewSession({ ...key, op: 'start', head })
    const first = await step(begin)
    if (first.phase !== 'diff') throw new Error('Expected diff request')
    return first.nonce
  }
  return { step, key, room, workKeys, start }
}
beforeEach(async () => {
  await exports.default.setReviewSettings(begin.settings)
})
afterEach(() => vi.restoreAllMocks())

it('replays a server-owned review after eviction without charging for past turns or accepting a second reply', async () => {
  const { step, key, room, workKeys, start } = fixture(19)
  await exports.default.putCredential({
    requestId: 'review-engine',
    provider: 'meta',
    secret: 'test-meta-credential',
  })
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
    const suspects = Array.from({ length: 6 }, (_, i) => ({
      place: 'page.ts:1',
      failure: `case ${i}`,
      checked: 'page.ts:1',
      outcome: 'prevented',
    }))
    return toolCallResponse({
      name: 'finish',
      arguments: {
        files: [{ file: path, risks: [], untested: '-', text_and_structure: '-' }],
        suspects,
      },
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
  expect(await step(results)).toEqual({ phase: 'publish' })
  expect(requests).toHaveLength(4)
  for (const request of requests.slice(1)) expect(request).toContain('1: const first = 2')
  const checkpoint = await exports.default.reviewSession({ ...key, op: 'publish' })
  expect(checkpoint.settings).toEqual(begin.settings)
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
