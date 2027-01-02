import { expect, it, vi } from 'vite-plus/test'
import { compactionBytes } from '#shared/server/reviewer-moves.js'
import { handleReview, reportTimeout } from './handle.js'
import type { Runner } from '#shared/server/reviewer-auth.js'
import type {
  PublishedFinding,
  ReviewChange,
  ReviewMove,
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
  let attempt: string | undefined
  const service = {
    reviewSession: vi.fn(async (request: ReviewSessionRequest) => {
      if (request.op === 'start') {
        if (attempt === request.attempt && !state.active) return { ...state }
        if (attempt && attempt !== request.attempt) {
          delete state.skipped
          delete state.inferenceDeadline
        }
        attempt = request.attempt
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
        if (!state.skipped) {
          state.lastCompletedHead = request.head
          if (request.base) state.lastCompletedBase = request.base
        }
      }
      if (request.op === 'stop') state.active = false
      return { ...state }
    }),
    reviewSettings: vi.fn(async () => selection),
    reviewStep: vi.fn(
      async (_key: ReviewSessionKey, input: ReviewStep): Promise<ReviewStepResult> => {
        if (input.op === 'begin') return { phase: 'diff', nonce }
        if (input.op === 'oversized') {
          state.skipped = 'review_diff_too_large'
          return { phase: 'publish' }
        }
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
    ci: vi.fn(async () => 'unit: success'),
    discussion: vi.fn(async () => ({ history, replies })),
    mergeBase: vi.fn(async (target: string): Promise<string | undefined> => target),
    changes: vi.fn(async (): Promise<ReviewChange[] | undefined> => undefined),
    moves: vi.fn(async (): Promise<ReviewMove[] | undefined> => undefined),
    isAncestor: vi.fn(async (from: string, to: string) => from === head && to === next),
    publish: vi.fn(async (report: ReviewReport) => {
      history.push(...report.findings.map((f) => ({ ...f, head: report.head })))
    }),
  }
  const deps = {
    verify: vi.fn(async () => ({
      ...runner,
      attempt: attempt ? String(Number(attempt) + Number(!state.active)) : runner.attempt,
    })),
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
  expect(await (await call(start)).json()).toEqual({ base: diff.base, head: next, nonce })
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
  expect(await response.json()).toEqual({ base: diff.base, head: next, nonce })
  expect(api.ci).toHaveBeenLastCalledWith(next)
  expect(api.discussion).toHaveBeenLastCalledWith(pr.user.login)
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

it.each(['e'.repeat(40), undefined])(
  'retains the full diff when the target tip is unchanged but the old merge base is %s',
  async (oldBase) => {
    const { state, api, pr, service, call } = fixture()
    state.lastCompletedHead = head
    state.lastCompletedBase = diff.base
    pr.head.sha = next
    api.mergeBase.mockResolvedValueOnce(oldBase)
    api.changes.mockResolvedValueOnce([])
    const files = [
      ...diff.files,
      { path: 'newly-reviewable.js', patch: 'R1 +unchanged head content', modified: true },
    ]
    const response = await call(start)
    await call({ ...diff, files })
    expect(service.reviewStep).toHaveBeenLastCalledWith(expect.anything(), {
      op: 'diff',
      base: diff.base,
      files,
      nonce,
    })
    expect(await response.json()).not.toHaveProperty('previousHead')
    expect(api.mergeBase).toHaveBeenCalledWith(diff.base, head)
    expect(api.changes).not.toHaveBeenCalled()
  },
)

it('does not reuse the previous diff across base changes or accept scope from the runner', async () => {
  const { call, api, pr, service, state } = fixture()
  state.lastCompletedHead = head
  state.lastCompletedBase = 'f'.repeat(40)
  pr.head.sha = next
  expect(await (await call(start)).json()).toEqual({ base: diff.base, head: next, nonce })
  expect((await call({ ...diff, incremental: true })).status).toBe(400)
  await call(diff)
  expect(api.changes).not.toHaveBeenCalled()
  expect(service.reviewStep).toHaveBeenLastCalledWith(expect.anything(), {
    op: 'diff',
    nonce,
    base: diff.base,
    files: diff.files,
  })
})

it.each(['initial', 'follow-up'])('keeps the %s scope when compacting a move', async (phase) => {
  const { call, api, service, state, pr } = fixture()
  const move = { filename: 'b.js', previous_filename: 'a.js', changes: 0 }
  const incremental = phase === 'follow-up'
  if (incremental) {
    state.lastCompletedHead = head
    state.lastCompletedBase = diff.base
    pr.head.sha = next
    api.changes.mockResolvedValueOnce([{ ...move, status: 'renamed', additions: 0, deletions: 0 }])
  }
  await call(start)
  api.moves.mockResolvedValueOnce([move])
  const files = [
    {
      path: 'a.js',
      modified: false,
      patch: 'deleted file mode 100644\n@@ -1 +0,0 @@\nL1 -foo\n',
    },
    {
      path: 'b.js',
      modified: false,
      patch: 'diff --git a/b.js b/b.js\nnew file mode 100644\n@@ -0,0 +1 @@\nR1 +foo\n',
    },
  ]
  if (incremental)
    files.push({ path: 'prior.js', modified: true, patch: `R1 +${'x'.repeat(compactionBytes)}` })
  await call({ ...diff, files })
  expect(api.moves).toHaveBeenCalledWith(pr.head.sha, diff.base)
  expect(service.reviewStep).toHaveBeenLastCalledWith(expect.anything(), {
    ...diff,
    ...(incremental && { incremental: true }),
    files: [{ path: 'b.js', modified: false, patch: 'rename from a.js\nrename to b.js\n' }],
  })
})

it('skips before loading moves when the raw diff exceeds the compaction budget', async () => {
  const { call, api, service } = fixture()
  await call(start)
  const files = [
    { path: 'a', modified: false, patch: 'deleted file mode 100644\n' },
    { path: 'b', modified: false, patch: `new file mode 100644\n${'x'.repeat(compactionBytes)}` },
  ]
  await call({ ...diff, files })
  expect(api.moves).not.toHaveBeenCalled()
  expect(service.reviewStep).toHaveBeenLastCalledWith(expect.anything(), { op: 'oversized', nonce })
})

it('keeps the review limit when move detection returns no matches', async () => {
  const { call, api, service } = fixture()
  await call(start)
  api.moves.mockResolvedValueOnce([])
  const files = [
    { path: 'a', modified: false, patch: 'deleted file mode 100644\n' },
    { path: 'b', modified: false, patch: `new file mode 100644\n${'x'.repeat(15_000_000)}` },
  ]
  await call({ ...diff, files })
  expect(api.moves).toHaveBeenCalledOnce()
  expect(service.reviewStep).toHaveBeenLastCalledWith(expect.anything(), { op: 'oversized', nonce })
})

it('measures the review budget after verifying large moves', async () => {
  const { call, api, service } = fixture()
  await call(start)
  api.moves.mockResolvedValueOnce([{ filename: 'b', previous_filename: 'a', changes: 0 }])
  const line = 'x'.repeat(6_000_000)
  const files = [
    { path: 'a', modified: false, patch: `deleted file mode 100644\n@@ -1 +0,0 @@\nL1 -${line}\n` },
    { path: 'b', modified: false, patch: `new file mode 100644\n@@ -0,0 +1 @@\nR1 +${line}\n` },
  ]
  await call({ ...diff, files })
  expect(service.reviewStep).toHaveBeenLastCalledWith(expect.anything(), {
    ...diff,
    files: [{ path: 'b', modified: false, patch: 'rename from a\nrename to b\n' }],
  })
})

it('isolates a single edited rename even when both Action paths remain in scope', async () => {
  const { call, api, service, state, pr } = fixture()
  state.lastCompletedHead = head
  state.lastCompletedBase = diff.base
  pr.head.sha = next
  const move = {
    filename: 'b',
    previous_filename: 'a',
    changes: 2,
    patch: '@@ -1 +1 @@\n-old\n+new',
  }
  api.changes.mockResolvedValueOnce([{ ...move, status: 'renamed', additions: 1, deletions: 1 }])
  api.moves.mockResolvedValueOnce([move])
  await call(start)
  await call({
    ...diff,
    files: [
      { path: 'a', modified: false, patch: 'deleted file mode 100644\n@@ -1 +0,0 @@\nL1 -old\n' },
      { path: 'b', modified: false, patch: 'new file mode 100644\n@@ -0,0 +1 @@\nR1 +new\n' },
    ],
  })
  expect(service.reviewStep).toHaveBeenLastCalledWith(expect.anything(), {
    ...diff,
    incremental: true,
    files: [
      {
        path: 'b',
        modified: true,
        patch: 'Latest edits: R1\nrename from a\nrename to b\n@@ -1 +1 @@\nL1 -old\nR1 +new\n',
      },
    ],
  })
})

it('keeps latest lines on a previously moved file alongside a new pure move', async () => {
  const { call, api, service, state, pr } = fixture()
  state.lastCompletedHead = head
  state.lastCompletedBase = diff.base
  pr.head.sha = next
  const pure = { filename: 'b', previous_filename: 'a', changes: 0 }
  const edit = {
    filename: 'd',
    previous_filename: 'c',
    changes: 2,
    patch: '@@ -1 +1 @@\n-old\n+new',
  }
  api.moves.mockResolvedValueOnce([pure, edit])
  api.changes.mockResolvedValueOnce([
    { ...pure, status: 'renamed', additions: 0, deletions: 0 },
    { filename: 'd', status: 'modified', additions: 1, deletions: 1, patch: edit.patch },
  ])
  const remove = (path: string, value: string) => ({
    path,
    modified: false,
    patch: `deleted file mode 100644\n@@ -1 +0,0 @@\nL1 -${value}\n`,
  })
  const add = (path: string, value: string) => ({
    path,
    modified: false,
    patch: `new file mode 100644\n@@ -0,0 +1 @@\nR1 +${value}\n`,
  })
  await call(start)
  await call({
    ...diff,
    files: [remove('a', 'same'), add('b', 'same'), remove('c', 'old'), add('d', 'new')],
  })
  expect(service.reviewStep).toHaveBeenLastCalledWith(expect.anything(), {
    ...diff,
    incremental: true,
    files: [
      { path: 'b', modified: false, patch: 'rename from a\nrename to b\n' },
      {
        path: 'd',
        modified: true,
        patch: 'Latest edits: R1\nrename from c\nrename to d\n@@ -1 +1 @@\nL1 -old\nR1 +new\n',
      },
    ],
  })
})

it.each([true, false])(
  'passes oversized reviews without bypassing prior responses (open=%s)',
  async (open) => {
    const { call, api, service, records, history } = fixture()
    if (open) history.push(...findings.map((f) => ({ ...f, head })))
    await call(start)
    const files = [{ path: 'a', modified: false, patch: '界'.repeat(4_000_000) }]
    const response = await call({ ...diff, files })
    expect(await response.json()).toEqual({
      done: true,
      skipped: true,
      total: history.length,
      open: history.length,
    })
    expect(service.reviewStep).toHaveBeenLastCalledWith(expect.anything(), {
      op: 'oversized',
      nonce,
    })
    expect(api.publish).not.toHaveBeenCalled()
    expect(records.at(-1)?.result).toMatchObject({
      skipped: 'review_diff_too_large',
      findings: expect.any(Array),
    })
    expect(api.check).toHaveBeenLastCalledWith(
      head,
      open ? 'failure' : 'success',
      expect.stringMatching(/skipped.*too large/i),
    )
    expect(service.reviewSession).toHaveBeenLastCalledWith(
      expect.objectContaining({ op: 'complete', delivered: history.map((f) => f.id) }),
    )
    expect(await (await call(start)).json()).toEqual({ base: diff.base, head, nonce })
  },
)

it('finishes a staged skip on a repeated start even after the inference deadline', async () => {
  const { state, service, call, api, deps } = fixture()
  state.active = true
  state.skipped = 'review_diff_too_large'
  state.inferenceDeadline = Date.now() - 1
  state.lastCompletedHead = next
  expect(await (await call(start)).json()).toEqual({ done: true, skipped: true, total: 0, open: 0 })
  expect(service.reviewStep).not.toHaveBeenCalled()
  expect(api.publish).not.toHaveBeenCalled()
  expect(state.lastCompletedHead).toBe(next)
  expect(state.skipped).toBe('review_diff_too_large')
  deps.verify.mockResolvedValueOnce(runner)
  expect(await (await call(start)).json()).toEqual({ skipped: true })
  expect(await (await call(start)).json()).toEqual({ head, base: diff.base, nonce })
  expect(service.reviewStep).toHaveBeenCalledWith(
    expect.objectContaining({ attempt: '2' }),
    expect.objectContaining({ op: 'begin' }),
  )
})

it('does not accept runner-declared skips or turn other failures into skips', async () => {
  const { call, service, api } = fixture()
  await call(start)
  expect((await call({ op: 'oversized', nonce })).status).toBe(400)
  service.reviewStep.mockRejectedValueOnce(new Error('review_diff_too_large'))
  expect((await call(diff)).status).toBe(502)
  await call({ op: 'fail' })
  expect(api.check).toHaveBeenLastCalledWith(head, 'error', expect.any(String))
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
  expect(service.reviewSession).toHaveBeenLastCalledWith(
    expect.objectContaining({ op: 'stop', reported: true }),
  )
})

it('acknowledges explicit failure reports after the inference deadline', async () => {
  const { state, call } = fixture()
  await call(start)
  state.inferenceDeadline = Date.now() - 1
  expect((await call({ op: 'fail' })).status).toBe(200)
})

it('preserves session usage when a publication step omits its metrics', async () => {
  const { state, call, records } = fixture()
  await call(start)
  await call(diff)
  state.metrics = {
    turns: 1,
    inputTokens: 40,
    outputTokens: 10,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    costUsd: 0.01,
    files: 1,
    lines: 1,
    reusedTurns: 0,
  }
  expect((await call(results)).ok).toBe(true)
  expect(records.at(-1)?.metrics).toEqual(state.metrics)
})

it('packs the newest complete discussions and accounts for replies beyond the first batch', async () => {
  const { state, pr, history, call, replies, service, records, api } = fixture()
  state.lastCompletedHead = head
  state.lastCompletedBase = diff.base
  pr.head.sha = next
  const first = findings[0]
  if (!first) throw new Error('Missing fixture')
  for (let i = 0; i < 6; i++) {
    const id = String(i).repeat(64)
    history.push({ ...first, head, id })
    replies.push({
      id,
      head,
      body: i === 5 ? `fixed ${next} corrected` : `rejected ${'x'.repeat(60000)}`,
    })
  }
  await call(start)
  const begin = service.reviewStep.mock.calls.at(-1)?.[1]
  if (begin?.op !== 'begin') throw new Error('Expected begin')
  expect(begin.prior?.map((item) => item.id)).toEqual(history.slice(1).map((item) => item.id))
  await call(diff)
  expect((await call(results)).ok).toBe(true)
  const outcome = records.at(-1)?.result
  if (!outcome || !('findings' in outcome)) throw new Error('Expected completed review')
  expect(outcome.findings.map((item) => item.id)).toEqual(history.map((item) => item.id))
  expect(outcome.findings.at(-1)?.state).toBe('fixed')
  expect(api.discussion).toHaveBeenCalledTimes(2)
  expect(api.discussion).toHaveBeenLastCalledWith(pr.user.login)
  expect(api.check).toHaveBeenLastCalledWith(next, 'success', expect.any(String))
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
  expect((await notify(key)).ok).toBe(true)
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

it('does not overwrite a failure status when stopped during the findings write', async () => {
  const { service, state, call, api } = fixture()
  await call(start)
  await call(diff)
  vi.spyOn(service, 'recordReview').mockImplementation(async ({ result }) => {
    if ('findings' in result) state.active = false
  })
  expect((await call(results)).ok).toBe(false)
  expect(api.check).toHaveBeenCalledTimes(1)
  expect(api.check).toHaveBeenCalledWith(head, 'pending', expect.any(String))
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
