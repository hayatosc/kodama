import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vite-plus/test'
import { connection, execute, reviewBase } from './action.mjs'
import { git } from './review.mjs'

let dir, base, previousHead, head
function snapshot(file, body) {
  writeFileSync(join(dir, file), body)
  git('add', file)
  git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.com', 'commit', '-qm', 'fixture')
  return git('rev-parse', 'HEAD').trim()
}
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'kodama-review-job-'))
  execFileSync('git', ['init', '-q', dir])
  vi.stubEnv('GIT_DIR', join(dir, '.git'))
  vi.stubEnv('GIT_WORK_TREE', dir)
  base = snapshot('page.js', 'const first = 1\n')
  previousHead = snapshot('page.js', 'const first = 0\n')
  head = snapshot('other.js', 'const other = 1\n')
})
afterEach(() => {
  vi.unstubAllEnvs()
  rmSync(dir, { recursive: true, force: true })
})
function event() {
  return {
    pull_request: {
      user: { type: 'User' },
      state: 'open',
      head: { sha: head, repo: { id: 1 } },
      base: { repo: { id: 1 } },
    },
  }
}

it('uses the previous review for a fast-forward, but never posts against the wrong left-side diff', () => {
  expect(reviewBase(base, head, previousHead)).toBe(previousHead)
  const replacement = snapshot('page.js', 'const first = 2\n')
  expect(reviewBase(base, replacement, previousHead)).toBe(base)
  expect(reviewBase(base, head, replacement)).toBe(base)
})

it('binds every request to the fixed Kodama audience, refreshes identity and refuses redirects', async () => {
  const request = vi.fn(async (url, options) => {
    expect(options.redirect).toBe('error')
    if (url instanceof URL) {
      expect(url.searchParams.get('audience')).toBe('https://kodama.hayatosc.dev/api/reviewer')
      return Response.json({ value: 'fixture' })
    }
    expect(url).toBe('https://kodama.hayatosc.dev/api/reviewer')
    expect(options.headers.authorization).toBe('Bearer fixture')
    return Response.json({ ok: true })
  })
  const send = connection(
    {
      ACTIONS_ID_TOKEN_REQUEST_URL: 'https://example.org/token?a=b',
      ACTIONS_ID_TOKEN_REQUEST_TOKEN: 'test',
    },
    request,
  )
  const clock = vi.spyOn(Date, 'now').mockReturnValue(1000)
  try {
    await Promise.all([send({ op: 'start' }), send({ op: 'progress' })])
    expect(request).toHaveBeenCalledTimes(3)
    clock.mockReturnValue(201000)
    await send({ op: 'finish' })
    expect(request).toHaveBeenCalledTimes(5)
  } finally {
    clock.mockRestore()
  }
})

it('delegates inference to Kodama and submits every finding, not a ranked subset', async () => {
  const settings = { provider: 'meta', modelId: 'muse-ember-1.1' }
  const findings = [{ severity: 'low' }, { severity: 'medium' }]
  const send = vi.fn(async ({ op }) =>
    op === 'start'
      ? { head, base, previousHead, settings, ci: 'CI passed' }
      : { total: 2, open: 2 },
  )
  await execute({
    event: event(),
    send,
    runReview: async (args) => {
      expect(args.base).toBe(previousHead)
      expect(args.ci).toBe('CI passed')
      await args.progress('initial')
      await args.complete({ messages: [] })
      return { findings }
    },
  })
  expect(send.mock.calls.map(([item]) => item)).toEqual([
    { op: 'start' },
    { op: 'progress', phase: 'initial' },
    { op: 'turn', turn: { messages: [], ...settings } },
    { op: 'finish', findings },
  ])
})

it('notifies Kodama if a start response is lost after the status became pending', async () => {
  const send = vi.fn().mockRejectedValueOnce(new Error('connection closed')).mockResolvedValue({})
  await expect(execute({ event: event(), send })).rejects.toThrow('connection closed')
  expect(send.mock.calls).toEqual([[{ op: 'start' }], [{ op: 'fail' }]])
})

it('only checks replies on a reviewed head, without triggering a second review', async () => {
  const runReview = vi.fn()
  const send = vi.fn(async () => ({ head, previousHead: head, total: 2, open: 1 }))
  await execute({ event: event(), send, runReview })
  expect(runReview).not.toHaveBeenCalled()
  expect(send).toHaveBeenLastCalledWith({ op: 'finish', findings: undefined })
})

it('skips bots, drafts and forks and records model failures without publishing partial results', async () => {
  const send = vi.fn(async () => ({ head, base }))
  for (const change of [
    { user: { type: 'Bot' } },
    { draft: true },
    { head: { repo: { id: 2 } } },
  ]) {
    const payload = event()
    Object.assign(payload.pull_request, change)
    await execute({ event: payload, send })
  }
  expect(send).not.toHaveBeenCalled()
  await expect(
    execute({
      event: event(),
      send,
      runReview: async () => {
        throw new Error('incomplete')
      },
    }),
  ).rejects.toThrow('incomplete')
  expect(send.mock.calls.map(([item]) => item.op)).toEqual(['start', 'fail'])
})
