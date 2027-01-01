import { expect, it, vi } from 'vite-plus/test'
import { handleReview, reportTimeout } from './handle.js'
import type { Runner } from '#shared/server/reviewer-auth.js'
import type {
  PublishedFinding,
  ReviewChange,
  ReviewResponse,
  ReviewReport,
} from '#shared/server/reviewer-github.js'
import type {
  ReviewRun,
  ReviewSessionRequest,
  ReviewSessionState,
  ReviewSessionKey,
  ReviewStep,
  ReviewStepResult,
} from '@kodama/agents/protocol'

const head = 'a'.repeat(40)
const next = 'b'.repeat(40)
const runner: Runner = {
  repository: 'org/project',
  repositoryId: '42',
  runId: '3',
  attempt: '1',
  event: 'pull_request',
  sha: 'c'.repeat(40),
  number: 4,
}
const findings = (['high', 'low'] as const).map((severity, index) => ({
  id: String(index).repeat(64),
  severity,
  message: `finding ${index}`,
  side: 'RIGHT' as const,
  path: 'a.js',
  line: 1,
}))
const nonce = crypto.randomUUID()
const lookupNonce = crypto.randomUUID()
const start = { op: 'start' }
const initial = { provider: 'meta', modelId: 'muse-ember-1.1' }
const changed = { provider: 'openai', modelId: 'gpt-4o-mini' }
const diff = {
  op: 'diff',
  nonce,
  base: 'd'.repeat(40),
  files: [{ path: 'a.js', patch: 'R1 +value', modified: true }],
}
const results = {
  op: 'results',
  nonce: lookupNonce,
  results: [{ text: '1: value', headPath: 'a.js', start: 1, end: 1 }],
}
function fixture() {
  const records: ReviewRun[] = []
  const history: PublishedFinding[] = []
  const replies: ReviewResponse[] = []
  const repo = { id: 42 }
  const pr = {
    number: 4,
    title: 'Fix pagination',
    user: { login: 'owner', type: 'User' },
    draft: false,
    state: 'open',
    head: { sha: head, repo },
    base: { sha: diff.base, repo },
  }
  const state: ReviewSessionState = { startedAt: new Date().toISOString(), head, active: false }
  let selection = initial
  const service = {
    reviewSession: vi.fn(async (request: ReviewSessionRequest) => {
      if (request.op === 'start') {
        if (!state.readyToPublish && state.lastCompletedHead !== request.head)
          state.settings = selection
        state.active = true
        state.head = request.head
        state.base = request.pull?.base
      }
      if (request.op === 'complete') {
        state.delivered = request.delivered
        delete state.pending
        delete state.readyToPublish
        state.active = false
        state.lastCompletedHead = request.head
        if (request.base) state.lastCompletedBase = request.base
      }
      if (request.op === 'stop') state.active = false
      return { ...state }
    }),
    reviewSettings: vi.fn(async () => selection),
    reviewStep: vi.fn(
      async (_key: ReviewSessionKey, input: ReviewStep): Promise<ReviewStepResult> => {
        if (input.op === 'begin') return { phase: 'diff', nonce }
        if (input.op === 'diff')
          return {
            phase: 'initial',
            nonce: lookupNonce,
            commands: [{ name: 'read', args: { path: 'a.js' } }],
          }
        state.pending = state.head === head ? findings : []
        state.readyToPublish = true
        return { phase: 'publish' }
      },
    ),
    recordReview: async (run: ReviewRun) => {
      records.push(run)
    },
  }
  const api = {
    pull: async () => pr,
    check: vi.fn(async () => {}),
    ci: async () => 'unit: success',
    discussion: vi.fn(async () => ({ history, replies })),
    changes: vi.fn(async (): Promise<ReviewChange[] | undefined> => undefined),
    isAncestor: vi.fn(async (from: string, to: string) => from === head && to === next),
    publish: vi.fn(async (report: ReviewReport) => {
      history.push(...report.findings.map((f) => ({ ...f, head: report.head })))
    }),
  }
  const deps = {
    verify: vi.fn(async () => runner),
    connect: vi.fn(async () => ({ api, head: async () => pr.head.sha })),
  }
  function call(input: object, token = 'Bearer identity') {
    return handleReview(
      new Request('https://kodama.hayatosc.dev/api/reviewer', {
        method: 'POST',
        headers: { authorization: token, 'content-type': 'application/json' },
        body: JSON.stringify({ version: 1, ...input }),
      }),
      service,
      deps,
    )
  }
  function changeModel() {
    selection = changed
  }
  return { call, api, service, records, history, replies, deps, pr, state, changeModel }
}

it('accepts only versioned Git data and never runner-supplied inference, progress or findings', async () => {
  const { call, service, api, deps, pr } = fixture()
  expect((await call(start, '')).status).toBe(401)
  deps.verify.mockRejectedValueOnce(new Error('invalid'))
  expect((await call(start)).status).toBe(403)
  expect(await (await call({ ...start, version: 2 })).json()).toEqual({
    error: 'unsupported_review_protocol',
    supported: 1,
  })
  for (const input of [
    { ...start, repository: 'another/repo' },
    { ...start, settings: changed },
    { ...diff, ...changed },
    { op: 'turn', turn: {} },
    { op: 'progress', phase: 'trace' },
    { op: 'finish', findings },
    { ...diff, files: [...diff.files, ...diff.files] },
    { ...results, nonce: '' },
    { ...results, findings },
  ]) {
    expect((await call(input)).status).toBe(400)
  }
  expect(service.reviewStep).not.toHaveBeenCalled()
  expect(deps.connect).not.toHaveBeenCalled()
  deps.connect.mockResolvedValueOnce({ api, head: async () => next })
  expect(await (await call(start)).json()).toEqual({ skipped: true })
  pr.user.type = 'Bot'
  expect(await (await call(start)).json()).toEqual({ skipped: true })
  pr.user.type = 'User'
  pr.head.repo = { id: 41 }
  expect(await (await call(start)).json()).toEqual({ skipped: true })
  expect(api.check).not.toHaveBeenCalled()
})

it('returns only lookups to the runner and publishes all server findings including low severity', async () => {
  const { call, api, service, replies, records, pr, changeModel } = fixture()
  expect(await (await call(start)).json()).toEqual({ head, base: diff.base, nonce })
  const key = { repositoryId: '42', runId: '3', attempt: '1', number: 4 }
  expect(service.reviewStep).toHaveBeenCalledWith(key, {
    op: 'begin',
    ci: 'unit: success',
    settings: initial,
  })
  changeModel()
  expect(await (await call(diff)).json()).toEqual({
    nonce: lookupNonce,
    commands: [{ name: 'read', args: { path: 'a.js' } }],
  })
  expect(await (await call(results)).json()).toEqual({ done: true, total: 2, open: 2 })
  expect(service.reviewStep).toHaveBeenLastCalledWith(key, results)
  expect(api.publish).toHaveBeenCalledWith({ head, findings })
  expect(api.check).toHaveBeenLastCalledWith(head, 'failure', expect.any(String))
  replies.push(
    { id: '0'.repeat(64), head, body: `fixed ${next} Added coverage` },
    { id: '1'.repeat(64), head, body: 'rejected Already guarded' },
  )
  expect(await (await call(start)).json()).toEqual({ done: true, total: 2, open: 1 })
  expect(api.publish).toHaveBeenCalledTimes(1)
  expect(service.reviewStep).toHaveBeenCalledTimes(3)
  expect(records).toHaveLength(5)
  for (const run of records) expect(run).toMatchObject(initial)
  pr.head.sha = next
  expect(await (await call(start)).json()).toMatchObject({ previousHead: head, head: next })
  await call(diff)
  expect(await (await call(results)).json()).toEqual({ done: true, total: 2, open: 0 })
  expect(api.check).toHaveBeenLastCalledWith(next, 'success', expect.any(String))
  expect(service.reviewSettings).not.toHaveBeenCalled()
  for (const run of records.slice(5)) expect(run).toMatchObject(changed)
  expect(records.at(-1)?.result).toMatchObject({
    findings: [
      { state: 'fixed', evidence: 'Added coverage' },
      { state: 'rejected', evidence: 'Already guarded' },
    ],
  })
})

it('narrows a fallback diff only against a completed review on the same base and passes prior decisions privately', async () => {
  const { call, api, service, pr, replies } = fixture()
  await call(start)
  await call(diff)
  await call(results)
  const evidence = 'The caller validates this case '.repeat(12).trim()
  replies.push({ id: '0'.repeat(64), head, body: `rejected ${evidence}` })
  pr.head.sha = next
  api.changes.mockResolvedValueOnce([
    {
      filename: 'a.js',
      status: 'modified',
      additions: 1,
      deletions: 1,
      patch: '@@ -1 +1 @@\n-old\n+value',
    },
  ])
  const response = await call(start)
  expect(await response.json()).toEqual({ base: diff.base, previousHead: head, head: next, nonce })
  expect(service.reviewStep).toHaveBeenLastCalledWith(
    expect.anything(),
    expect.objectContaining({
      prior: expect.arrayContaining([
        expect.objectContaining({ state: 'rejected', evidence, side: 'RIGHT' }),
      ]),
    }),
  )
  await call({
    ...diff,
    files: [...diff.files, { path: 'unchanged.js', modified: true, patch: 'R1 +earlier' }],
  })
  expect(api.changes).toHaveBeenCalledWith(head, next)
  expect(service.reviewStep).toHaveBeenLastCalledWith(
    expect.anything(),
    expect.objectContaining({ op: 'diff', files: diff.files, incremental: true }),
  )
})

it.each(['reverted', 'missing', 'unknown'])(
  'checks a %s path before omitting it from the follow-up',
  async (reason) => {
    const { call, api, pr, state, service } = fixture()
    state.lastCompletedHead = head
    state.lastCompletedBase = diff.base
    pr.head.sha = next
    const change: ReviewChange = {
      filename: 'a.js',
      status: 'modified',
      additions: 1,
      deletions: 1,
      patch: '@@ -1 +1 @@\n-old\n+value',
    }
    const reverted = { ...change, filename: 'reverted.ts' }
    const unchanged = { path: 'unchanged.js', modified: true, patch: 'R1 +earlier' }
    const files = [...diff.files, unchanged]
    const final = [change, { ...change, filename: unchanged.path }]
    api.changes
      .mockResolvedValueOnce([change, reverted])
      .mockResolvedValueOnce(
        reason === 'unknown' ? undefined : reason === 'missing' ? [...final, reverted] : final,
      )
    await call(start)
    await call({ ...diff, files })
    expect(api.changes).toHaveBeenLastCalledWith(diff.base, next)
    expect(service.reviewStep).toHaveBeenLastCalledWith(
      expect.anything(),
      expect.objectContaining({ op: 'diff', files: reason === 'reverted' ? diff.files : files }),
    )
  },
)

it('falls back for a legacy review with an unknown base and fences a mid-review base change', async () => {
  const { call, api, pr, state } = fixture()
  state.lastCompletedHead = head
  pr.head.sha = next
  expect(await (await call(start)).json()).not.toHaveProperty('previousHead')
  pr.base.sha = 'e'.repeat(40)
  expect((await call(diff)).status).toBe(409)
  expect(api.publish).not.toHaveBeenCalled()
  expect((await call({ op: 'fail' })).ok).toBe(true)
  expect(api.check).toHaveBeenLastCalledWith(next, 'error', expect.any(String))
})

it('narrows after the target branch advances when Git still reports the last reviewed base', async () => {
  const { call, api, pr, state, service } = fixture()
  state.lastCompletedHead = head
  state.lastCompletedBase = diff.base
  pr.head.sha = next
  pr.base.sha = 'e'.repeat(40)
  expect(await (await call(start)).json()).not.toHaveProperty('previousHead')
  api.changes.mockResolvedValueOnce([])
  await call(diff)
  expect(api.changes).toHaveBeenCalledWith(head, next)
  expect(service.reviewStep).toHaveBeenLastCalledWith(
    expect.anything(),
    expect.objectContaining({ files: [], incremental: true }),
  )
})

it('does not reuse the previous diff across base changes or accept scope from the runner', async () => {
  const { call, api, pr, service, state } = fixture()
  state.lastCompletedHead = head
  state.lastCompletedBase = 'f'.repeat(40)
  pr.head.sha = next
  expect(await (await call(start)).json()).toEqual({ base: diff.base, head: next, nonce })
  expect((await call({ ...diff, incremental: true })).status).toBe(400)
  await call(diff)
  expect(api.changes).not.toHaveBeenCalled()
  expect(service.reviewStep).toHaveBeenLastCalledWith(
    expect.anything(),
    expect.objectContaining({ files: diff.files }),
  )
})

it('stops before the Actions hard deadline, reporting failure without publishing incomplete findings', async () => {
  const { call, api, state, service, records } = fixture()
  await call(start)
  state.inferenceDeadline = Date.now() - 1000
  expect((await call(diff)).ok).toBe(false)
  expect(state.active).toBe(false)
  expect(service.reviewStep).toHaveBeenCalledTimes(1)
  expect(api.publish).not.toHaveBeenCalled()
  expect(api.check).toHaveBeenLastCalledWith(head, 'error', expect.any(String))
  expect(records.at(-1)?.result).toEqual({ failed: true })
})

it('does not block publication or response checks at the inference deadline', async () => {
  const { state, call, api, records } = fixture()
  state.readyToPublish = true
  state.pending = findings
  state.inferenceDeadline = Date.now() - 1000
  expect((await call(start)).ok).toBe(true)
  expect((await call(start)).ok).toBe(true)
  expect(api.publish).toHaveBeenCalledTimes(1)
  expect(records.at(-1)?.result).toHaveProperty('findings')
})

it('treats prior discussion as optional for inference but mandatory for publication', async () => {
  const { state, call, api, service, pr } = fixture()
  state.lastCompletedHead = head
  state.lastCompletedBase = diff.base
  pr.head.sha = next
  api.discussion.mockRejectedValue(new Error('unavailable'))
  expect((await call(start)).ok).toBe(true)
  expect(service.reviewStep).toHaveBeenCalledWith(
    expect.anything(),
    expect.objectContaining({ op: 'begin' }),
  )
  await call(diff)
  expect((await call(results)).ok).toBe(false)
  expect(api.check).not.toHaveBeenCalledWith(next, 'success', expect.anything())
})

it('only reports a watchdog error for the expired attempt and uses its stored head and repository', async () => {
  const { state, service, api } = fixture()
  const key = { repositoryId: '42', runId: '3', attempt: '1', number: 4 }
  const connect = vi.fn(async () => api)
  const notify = (data: object) =>
    reportTimeout(
      new Request('https://review-timeout.internal/api/reviewer', {
        method: 'POST',
        body: JSON.stringify(data),
      }),
      service,
      connect,
    )
  await expect(notify({ ...key, head: next })).rejects.toThrow()
  await notify(key)
  expect(connect).not.toHaveBeenCalled()
  state.timedOutRepo = runner.repository
  await notify(key)
  expect(service.reviewSession).toHaveBeenCalledWith({ ...key, op: 'read' })
  expect(connect).toHaveBeenCalledWith({ ...key, repository: runner.repository })
  expect(api.check).toHaveBeenCalledWith(head, 'error', expect.any(String))
  api.check.mockClear()
  connect.mockImplementationOnce(async () => {
    service.reviewSession.mockRejectedValueOnce(new Error('review_session_stale'))
    return api
  })
  await expect(notify(key)).rejects.toThrow('review_session_stale')
  expect(api.check).not.toHaveBeenCalled()
})

it('resumes staged publication without inference and refuses to forget deleted comments', async () => {
  const { call, service, api, history, records, changeModel } = fixture()
  await call(start)
  changeModel()
  await call(diff)
  api.publish.mockRejectedValueOnce(new Error('connection lost'))
  expect((await call(results)).status).toBe(502)
  await call({ op: 'fail' })
  expect(await (await call(start)).json()).toEqual({ done: true, total: 2, open: 2 })
  expect(service.reviewStep).toHaveBeenCalledTimes(3)
  expect(api.publish).toHaveBeenLastCalledWith({ head, findings })
  expect(records).toContainEqual(expect.objectContaining({ ...initial, result: { failed: true } }))
  for (const run of records) expect(run).toMatchObject(initial)
  history.pop()
  expect((await call(start)).status).toBe(502)
  expect(api.check).not.toHaveBeenCalledWith(head, 'success', expect.any(String))
})

it('clears the pending status even when progress storage is unavailable', async () => {
  const { call, api, service, state } = fixture()
  vi.spyOn(service, 'recordReview').mockRejectedValue(new Error('storage unavailable'))
  expect((await call(start)).status).toBe(502)
  expect((await call({ op: 'fail' })).status).toBe(502)
  expect(state.active).toBe(false)
  expect(api.check).toHaveBeenLastCalledWith(head, 'error', expect.any(String))
})

it('cannot pass a review if a comment is missing, the job failed or the head changed', async () => {
  const { api, call, records, pr, state } = fixture()
  await call(start)
  pr.head.sha = next
  expect((await call(diff)).status).toBe(409)
  expect(api.publish).not.toHaveBeenCalled()
  pr.head.sha = head
  await call(diff)
  api.publish.mockResolvedValueOnce(undefined)
  expect((await call(results)).ok).toBe(false)
  expect((await call({ op: 'fail' })).ok).toBe(true)
  expect(records.at(-1)?.result).toEqual({ failed: true })
  expect(state.active).toBe(false)
  expect(api.check).toHaveBeenLastCalledWith(head, 'error', expect.any(String))
})
