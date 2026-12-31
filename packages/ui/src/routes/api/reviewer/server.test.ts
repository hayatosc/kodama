import { expect, it, vi } from 'vite-plus/test'
import { handleReview } from './handle.js'
import type { Runner } from '#shared/server/reviewer-auth.js'
import type {
  PublishedFinding,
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
  const service = {
    reviewSession: vi.fn(async (request: ReviewSessionRequest) => {
      if (request.op === 'start') {
        state.active = true
        state.head = request.head
      }
      if (request.op === 'complete') {
        state.delivered = request.delivered
        delete state.pending
        delete state.readyToPublish
        state.active = false
        state.lastCompletedHead = request.head
      }
      if (request.op === 'stop') state.active = false
      return { ...state }
    }),
    reviewSettings: async () => ({ provider: 'meta', modelId: 'muse-ember-1.1' }),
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
    history: async () => history,
    responses: async () => replies,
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
  return { call, api, service, records, history, replies, deps, pr, state }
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
  const { call, api, service, replies, records, pr } = fixture()
  expect(await (await call(start)).json()).toEqual({ head, base: diff.base, nonce })
  const key = { repositoryId: '42', runId: '3', attempt: '1', number: 4 }
  expect(service.reviewStep).toHaveBeenCalledWith(key, {
    op: 'begin',
    ci: 'unit: success',
    settings: await service.reviewSettings(),
  })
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
  pr.head.sha = next
  expect(await (await call(start)).json()).toMatchObject({ previousHead: head, head: next })
  await call(diff)
  expect(await (await call(results)).json()).toEqual({ done: true, total: 2, open: 0 })
  expect(api.check).toHaveBeenLastCalledWith(next, 'success', expect.any(String))
  expect(records.at(-1)?.result).toMatchObject({
    findings: [
      { state: 'fixed', evidence: 'Added coverage' },
      { state: 'rejected', evidence: 'Already guarded' },
    ],
  })
})

it('resumes staged publication without inference and refuses to forget deleted comments', async () => {
  const { call, service, api, history } = fixture()
  await call(start)
  await call(diff)
  api.publish.mockRejectedValueOnce(new Error('connection lost'))
  expect((await call(results)).status).toBe(502)
  await call({ op: 'fail' })
  expect(await (await call(start)).json()).toEqual({ done: true, total: 2, open: 2 })
  expect(service.reviewStep).toHaveBeenCalledTimes(3)
  expect(api.publish).toHaveBeenLastCalledWith({ head, findings })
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
