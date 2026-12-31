import { exportJWK, exportPKCS8, generateKeyPair, jwtVerify, SignJWT } from 'jose'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vite-plus/test'
import { reviewerConfig } from './agent-service.server.js'
import {
  appAccess,
  mergeHead,
  verifyRunner,
  type ReviewerConfig,
  type Runner,
} from './reviewer-auth.js'

const env = vi.hoisted(() => ({}))
vi.mock('cloudflare:workers', () => ({ env }))

const actions = await generateKeyPair('RS256', { extractable: true })
const jwk = { ...(await exportJWK(actions.publicKey)), kid: 'actions', alg: 'RS256' }
const app = await generateKeyPair('RS256', { extractable: true })
const config: ReviewerConfig = {
  appId: '101',
  privateKey: await exportPKCS8(app.privateKey),
  repositoryIds: ['123', '456'],
}
const runner: Runner = {
  repository: 'example/review-me',
  repositoryId: '123',
  number: 42,
  sha: 'a'.repeat(40),
  runId: '6789',
  attempt: '2',
  event: 'pull_request',
}
const workflow = 'hayatosc/kodama/.github/workflows/kodama-review.yml'
const now = Math.floor(Date.now() / 1000)

function token(claims: Record<string, unknown> = {}, key = actions.privateKey, alg = 'RS256') {
  return new SignJWT({
    iss: 'https://token.actions.githubusercontent.com',
    aud: 'https://kodama.hayatosc.dev/api/reviewer',
    iat: now,
    exp: now + 300,
    nbf: now - 1,
    job_workflow_ref: `${workflow}@refs/heads/main`,
    workflow_ref: 'example/review-me/.github/workflows/pr.yml@refs/pull/42/merge',
    repository: runner.repository,
    repository_id: runner.repositoryId,
    ref: 'refs/pull/42/merge',
    sha: runner.sha,
    event_name: runner.event,
    run_id: runner.runId,
    run_attempt: runner.attempt,
    ...claims,
  })
    .setProtectedHeader({ alg, kid: 'actions' })
    .sign(key)
}

afterEach(() => {
  vi.restoreAllMocks()
  vi.useRealTimers()
})

it('reads the optional Worker settings and fails closed without them', async () => {
  const fetch = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('Unexpected request'))
  const empty = reviewerConfig()
  await expect(verifyRunner(await token(), empty)).rejects.toThrow('not configured')
  await expect(appAccess(runner, empty)).rejects.toThrow('not configured')
  expect(fetch).not.toHaveBeenCalled()
  Object.assign(env, {
    REVIEWER_REPOSITORY_IDS: '123, 456',
    REVIEWER_GITHUB_APP_ID: config.appId,
    REVIEWER_GITHUB_APP_PRIVATE_KEY: config.privateKey,
    REVIEWER_WORKFLOW_SHA: runner.sha,
  })
  expect(reviewerConfig()).toEqual({ ...config, workflowSha: runner.sha })
})

describe('verifyRunner', () => {
  beforeEach(() => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) => {
      expect(url).toBe('https://token.actions.githubusercontent.com/.well-known/jwks')
      return Response.json({ keys: [jwk] })
    })
  })

  it('trusts the reusable job for both PR events, independent of the caller workflow', async () => {
    await expect(verifyRunner(await token(), config)).resolves.toEqual(runner)
    const event = 'pull_request_review_comment'
    await expect(verifyRunner(await token({ event_name: event }), config)).resolves.toEqual({
      ...runner,
      event,
    })
  })

  it('requires both reusable workflow claims to match a configured commit pin', async () => {
    const workflowSha = 'b'.repeat(40)
    const pinned = { ...config, workflowSha }
    const claims = { job_workflow_ref: `${workflow}@${workflowSha}`, job_workflow_sha: workflowSha }
    await expect(verifyRunner(await token(claims), pinned)).resolves.toEqual(runner)
    await expect(verifyRunner(await token(claims), config)).rejects.toThrow()
    await expect(
      verifyRunner(await token({ job_workflow_sha: workflowSha }), pinned),
    ).rejects.toThrow()
    for (const sha of [undefined, runner.sha]) {
      await expect(
        verifyRunner(await token({ ...claims, job_workflow_sha: sha }), pinned),
      ).rejects.toThrow()
    }
    for (const sha of ['refs/heads/main', workflowSha.toUpperCase(), 'abc']) {
      await expect(verifyRunner(await token(), { ...config, workflowSha: sha })).rejects.toThrow(
        'not configured',
      )
    }
  })

  it.each([
    { iss: 'https://example.org' },
    { aud: 'https://example.org' },
    { iat: undefined },
    { iat: now + 60 },
    { iat: now - 601 },
    { exp: undefined },
    { exp: now - 1 },
    { nbf: now + 60 },
    { job_workflow_ref: undefined, workflow_ref: `${workflow}@refs/heads/main` },
    { job_workflow_ref: `${workflow}@refs/heads/feature` },
    { job_workflow_ref: `example/review-me/.github/workflows/kodama-review.yml@refs/heads/main` },
    { repository_id: '12' },
    { repository_id: 123 },
    { repository: 'org/..' },
    { repository: 'x/y/z' },
    { ref: 'refs/pull/0/merge' },
    { ref: 'refs/pull/1/head' },
    { ref: 'refs/pull/9007199254740992/merge' },
    { event_name: 'pull_request_target' },
    { event_name: 'push' },
    { sha: 'x'.repeat(40) },
    { run_id: undefined },
    { run_id: 123 },
    { run_attempt: '0' },
    { run_attempt: '1.5' },
  ])('rejects invalid claims %j', async (claims) => {
    await expect(verifyRunner(await token(claims), config)).rejects.toThrow()
  })

  it('rejects another signer and other algorithms', async () => {
    await expect(verifyRunner(await token({}, app.privateKey), config)).rejects.toThrow()
    const ec = await generateKeyPair('ES256')
    await expect(verifyRunner(await token({}, ec.privateKey, 'ES256'), config)).rejects.toThrow(
      'alg',
    )
  })
})

describe('appAccess', () => {
  const installation = { id: 654, app_id: 101, app_slug: 'kodama-review' }

  it('authenticates as the app and reuses only unexpired, repository-scoped installation tokens', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, init) => {
      const authorization = new Headers(init?.headers).get('authorization') ?? ''
      expect(authorization).toMatch(/^Bearer /)
      const { payload } = await jwtVerify(authorization.slice(7), app.publicKey, {
        algorithms: ['RS256'],
        issuer: config.appId,
      })
      const seconds = Math.floor(Date.now() / 1000)
      expect(payload).toMatchObject({ iat: seconds - 60, exp: seconds + 540 })
      expect(init?.redirect).toBe('manual')
      if (url === `https://api.github.com/repos/${runner.repository}/installation`)
        return Response.json(installation)
      expect(url).toBe('https://api.github.com/app/installations/654/access_tokens')
      expect(init?.method).toBe('POST')
      if (typeof init?.body !== 'string') throw new Error('Expected a JSON request body')
      expect(JSON.parse(init.body)).toEqual({
        repository_ids: [123],
        permissions: {
          contents: 'read',
          checks: 'read',
          statuses: 'write',
          pull_requests: 'write',
        },
      })
      return Response.json({
        token: `installation-${seconds}`,
        expires_at: new Date(Date.now() + 3600000).toISOString(),
      })
    })
    const access = await appAccess(runner, config)
    expect(access.botLogin).toBe('kodama-review[bot]')
    expect(await appAccess({ ...runner, number: 99 }, config)).toEqual(access)
    await expect(appAccess(runner, { ...config, repositoryIds: ['456'] })).rejects.toThrow()
    await expect(appAccess(runner, { ...config, privateKey: '' })).rejects.toThrow()
    expect(fetch).toHaveBeenCalledTimes(2)
    vi.advanceTimersByTime(59 * 60000)
    expect((await appAccess(runner, config)).token).not.toBe(access.token)
    expect(fetch).toHaveBeenCalledTimes(4)
  })

  it('bounds the installation cache and never reuses tokens across repositories', async () => {
    const repositoryIds = Array.from({ length: 65 }, (_, index) => String(5000 + index))
    const scoped = { ...config, repositoryIds }
    let issued = 0
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (_, init) => {
      if (init?.method !== 'POST') return Response.json(installation)
      return Response.json({
        token: `scoped-${++issued}`,
        expires_at: new Date(Date.now() + 3600000).toISOString(),
      })
    })
    const access = (repositoryId: string) =>
      appAccess({ ...runner, repositoryId, repository: `example/repo-${repositoryId}` }, scoped)
    for (const id of repositoryIds) await access(id)
    expect(issued).toBe(65)
    expect((await access('5064')).token).toBe('scoped-65')
    expect((await access('5000')).token).toBe('scoped-66')
  })

  it('rejects a missing or mismatched installation and invalid tokens without caching failures', async () => {
    const other = { ...runner, repositoryId: '456', repository: 'example/another' }
    const fetch = vi
      .spyOn(globalThis, 'fetch')
      .mockRejectedValue(new Error('Unexpected request'))
      .mockResolvedValueOnce(new Response('not available', { status: 404 }))
      .mockResolvedValueOnce(Response.json({ ...installation, app_id: 102 }))
      .mockResolvedValueOnce(Response.json(installation))
      .mockResolvedValueOnce(
        Response.json({ token: 'expired', expires_at: new Date(0).toISOString() }),
      )
    await expect(appAccess(other, config)).rejects.toThrow('404')
    await expect(appAccess(other, config)).rejects.toThrow('installation')
    await expect(appAccess(other, config)).rejects.toThrow('token')
    expect(fetch).toHaveBeenCalledTimes(4)
  })
})

describe('mergeHead', () => {
  const base = { sha: 'c'.repeat(40) }
  const head = { sha: 'd'.repeat(40) }

  it('reads the second parent of the exact OIDC merge commit', async () => {
    const fetch = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(Response.json({ sha: runner.sha, parents: [base, head] }))
    await expect(mergeHead(runner, 'installation')).resolves.toBe(head.sha)
    expect(fetch).toHaveBeenCalledWith(
      `https://api.github.com/repos/${runner.repository}/git/commits/${runner.sha}`,
      expect.objectContaining({
        headers: expect.objectContaining({ authorization: 'Bearer installation' }),
      }),
    )
  })

  it.each([
    { sha: head.sha, parents: [base, head] },
    { sha: runner.sha },
    { sha: runner.sha, parents: [base] },
    { sha: runner.sha, parents: [base, head, head] },
    { sha: runner.sha, parents: [base, { sha: 'short' }] },
  ])('rejects malformed or unrelated merges %j', async (commit) => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(Response.json(commit))
    await expect(mergeHead(runner, 'installation')).rejects.toThrow('merge commit')
  })
})
