import { expect, it, vi } from 'vite-plus/test'
import { handleReview } from './handle.js'
import type { Runner } from '#shared/server/reviewer-auth.js'
import type {
  PublishedFinding,
  ReviewResponse,
  ReviewReport,
} from '#shared/server/reviewer-github.js'
import type { ReviewRun, ReviewSessionRequest, ReviewSessionState } from '@kodama/agents/protocol'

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
    base: { sha: 'd'.repeat(40), repo },
  }
  const state: ReviewSessionState = {
    startedAt: new Date().toISOString(),
    head,
    active: false,
  }
  const service = {
    reviewSession: vi.fn(async (request: ReviewSessionRequest) => {
      if (request.op === 'start') {
        state.active = true
        state.head = request.head
      }
      if (request.op === 'publish' && request.findings) {
        state.pending ??= request.findings
        state.readyToPublish = true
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
    reviewTurn: vi.fn(async () => ({ role: 'assistant', content: [] })),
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
  function call(input: unknown, token = 'Bearer identity') {
    return handleReview(
      new Request('https://kodama.hayatosc.dev/api/reviewer', {
        method: 'POST',
        headers: { authorization: token, 'content-type': 'application/json' },
        body: JSON.stringify(input),
      }),
      service,
      deps,
    )
  }
  return { call, api, service, records, history, replies, deps, pr, state }
}

it('binds jobs to their OIDC identity, rejects stale sessions and ignores excluded PRs', async () => {
  const { call, service, api, deps, pr } = fixture()
  expect((await call({ op: 'start' }, '')).status).toBe(401)
  deps.verify.mockRejectedValueOnce(new Error('invalid'))
  expect((await call({ op: 'start' })).status).toBe(403)
  expect((await call({ op: 'start', repository: 'another/repo' })).status).toBe(400)
  expect((await call({ op: 'turn', turn: {} })).ok).toBe(false)
  expect(service.reviewTurn).not.toHaveBeenCalled()
  expect(deps.connect).not.toHaveBeenCalled()
  deps.connect.mockResolvedValueOnce({ api, head: async () => next })
  expect(await (await call({ op: 'start' })).json()).toEqual({ skipped: true })
  pr.user.type = 'Bot'
  expect(await (await call({ op: 'start' })).json()).toEqual({ skipped: true })
  pr.user.type = 'User'
  pr.head.repo = { id: 41 }
  expect(await (await call({ op: 'start' })).json()).toEqual({ skipped: true })
  expect(api.check).not.toHaveBeenCalled()
})

it('publishes every finding then rechecks all prior responses without a second inference pass', async () => {
  const { call, api, service, replies, records, pr } = fixture()
  expect(await (await call({ op: 'start' })).json()).toMatchObject({
    head,
    ci: 'unit: success',
    settings: { modelId: 'muse-ember-1.1' },
  })
  expect(service.reviewSession).toHaveBeenCalledWith({
    op: 'start',
    repositoryId: '42',
    runId: '3',
    attempt: '1',
    number: 4,
    head,
  })
  expect((await call({ op: 'turn', turn: { messages: [] } })).ok).toBe(true)
  expect((await call({ op: 'progress', phase: 'trace' })).ok).toBe(true)
  expect(await (await call({ op: 'finish', findings })).json()).toEqual({ total: 2, open: 2 })
  expect(api.publish).toHaveBeenCalledWith({ head, findings })
  expect(api.check).toHaveBeenLastCalledWith(head, 'failure', expect.any(String))
  replies.push(
    { id: '0'.repeat(64), head, body: `fixed ${next} Added coverage` },
    { id: '1'.repeat(64), head, body: 'rejected Already guarded' },
  )
  await call({ op: 'start' })
  expect(await (await call({ op: 'finish' })).json()).toEqual({ total: 2, open: 1 })
  expect(api.publish).toHaveBeenCalledTimes(1)
  pr.head.sha = next
  expect(await (await call({ op: 'start' })).json()).toMatchObject({
    previousHead: head,
    head: next,
  })
  expect(await (await call({ op: 'finish', findings: [] })).json()).toEqual({ total: 2, open: 0 })
  expect(api.check).toHaveBeenLastCalledWith(next, 'success', expect.any(String))
  expect(records.at(-1)?.result).toMatchObject({
    findings: [
      { state: 'fixed', evidence: 'Added coverage' },
      { state: 'rejected', evidence: 'Already guarded' },
    ],
  })
  expect(service.reviewTurn).toHaveBeenCalledTimes(1)
})

it('resumes a staged publication without rerunning the model and refuses to forget deleted comments', async () => {
  const { call, api, history } = fixture()
  await call({ op: 'start' })
  api.publish.mockRejectedValueOnce(new Error('connection lost'))
  expect((await call({ op: 'finish', findings })).status).toBe(502)
  await call({ op: 'fail' })
  expect(await (await call({ op: 'start' })).json()).toMatchObject({ previousHead: head })
  expect(await (await call({ op: 'finish' })).json()).toEqual({ total: 2, open: 2 })
  expect(api.publish).toHaveBeenLastCalledWith({ head, findings })
  history.pop()
  await call({ op: 'start' })
  expect((await call({ op: 'finish' })).status).toBe(502)
  expect(api.check).not.toHaveBeenCalledWith(head, 'success', expect.any(String))
})

it('clears the pending status even when progress storage is unavailable', async () => {
  const { call, api, service, state } = fixture()
  vi.spyOn(service, 'recordReview').mockRejectedValue(new Error('storage unavailable'))
  expect((await call({ op: 'start' })).status).toBe(502)
  expect((await call({ op: 'fail' })).status).toBe(502)
  expect(state.active).toBe(false)
  expect(api.check).toHaveBeenLastCalledWith(head, 'error', expect.any(String))
})

it('cannot pass a review if a comment is missing, the job failed or the head changed', async () => {
  const { api, call, records, pr, state } = fixture()
  await call({ op: 'start' })
  expect((await call({ op: 'finish' })).status).toBe(400)
  pr.head.sha = next
  expect((await call({ op: 'finish', findings })).status).toBe(409)
  expect(api.publish).not.toHaveBeenCalled()
  pr.head.sha = head
  api.publish.mockResolvedValueOnce(undefined)
  expect((await call({ op: 'finish', findings })).ok).toBe(false)
  expect((await call({ op: 'fail' })).ok).toBe(true)
  expect(records.at(-1)?.result).toEqual({ failed: true })
  expect(state.active).toBe(false)
  expect(api.check).toHaveBeenLastCalledWith(head, 'error', expect.any(String))
})
