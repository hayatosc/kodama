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
const workflowPath = '.github/workflows/review.yml'
const ref = 'refs/pull/42/merge'
const workflowRef = `${runner.repository}/${workflowPath}@${ref}`
const now = Math.floor(Date.now() / 1000)

function token(claims: Record<string, unknown> = {}, key = actions.privateKey, alg = 'RS256') {
  return new SignJWT({
    iss: 'https://token.actions.githubusercontent.com',
    aud: 'https://kodama.hayatosc.dev/api/reviewer',
    iat: now,
    exp: now + 300,
    nbf: now - 1,
    workflow_ref: workflowRef,
    workflow_sha: runner.sha,
    runner_environment: 'github-hosted',
    repository: runner.repository,
    repository_id: runner.repositoryId,
    ref,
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
  })
  expect(reviewerConfig()).toEqual(config)
})

describe('verifyRunner', () => {
  beforeEach(() => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) => {
      expect(url).toBe('https://token.actions.githubusercontent.com/.well-known/jwks')
      return Response.json({ keys: [jwk] })
    })
  })

  it.each(['pull_request', 'pull_request_review_comment'])(
    'trusts the direct review workflow on the %s merge ref',
    async (event) => {
      const claims = { event_name: event }
      await expect(verifyRunner(await token(claims), config)).resolves.toEqual({ ...runner, event })
      const job = { ...claims, job_workflow_ref: workflowRef, job_workflow_sha: runner.sha }
      await expect(verifyRunner(await token(job), config)).resolves.toEqual({ ...runner, event })
    },
  )

  it.each([
    { iss: 'https://example.org' },
    { aud: 'https://example.org' },
    { iat: undefined },
    { iat: now + 60 },
    { iat: now - 601 },
    { exp: undefined },
    { exp: now - 1 },
    { nbf: now + 60 },
    { workflow_ref: undefined, job_workflow_ref: workflowRef },
    { workflow_ref: `example/other/${workflowPath}@${ref}` },
    { workflow_ref: `${runner.repository}/.github/workflows/pr.yml@${ref}` },
    { workflow_ref: `${runner.repository}/${workflowPath}@refs/heads/main` },
    { workflow_ref: `${runner.repository}/${workflowPath}@refs/pull/43/merge` },
    { workflow_sha: undefined, job_workflow_sha: runner.sha },
    { workflow_sha: 'b'.repeat(40) },
    { job_workflow_ref: 'hayatosc/kodama/.github/workflows/kodama-review.yml@refs/heads/main' },
    { job_workflow_sha: 'b'.repeat(40) },
    { runner_environment: undefined },
    { runner_environment: 'self-hosted' },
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
  it('requires conversion of GitHub PKCS#1 downloads before provisioning', async () => {
    await expect(
      appAccess(runner, { ...config, privateKey: '-----BEGIN RSA PRIVATE KEY-----' }),
    ).rejects.toThrow('PKCS#8 PEM')
  })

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
    const otherPull = { ...runner, number: 99 }
    expect(await appAccess(otherPull, config)).toEqual(access)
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

  const commit = { sha: runner.sha, parents: [base, head] }
  const workflow = { type: 'file', path: workflowPath, sha: 'e'.repeat(40) }
  const repo = `https://api.github.com/repos/${runner.repository}`

  function mockMerge(mergeFile: Response, baseFile: Response) {
    return vi
      .spyOn(globalThis, 'fetch')
      .mockRejectedValue(new Error('Unexpected request'))
      .mockResolvedValueOnce(Response.json(commit))
      .mockResolvedValueOnce(mergeFile)
      .mockResolvedValueOnce(baseFile)
  }

  it('returns the second parent only when the merge and first parent share the workflow blob', async () => {
    const fetch = mockMerge(Response.json(workflow), Response.json(workflow))
    await expect(mergeHead(runner, 'installation')).resolves.toBe(head.sha)
    const options = expect.objectContaining({
      redirect: 'manual',
      headers: expect.objectContaining({ authorization: 'Bearer installation' }),
    })
    expect(fetch.mock.calls).toEqual([
      [`${repo}/git/commits/${runner.sha}`, options],
      [`${repo}/contents/${workflowPath}?ref=${runner.sha}`, options],
      [`${repo}/contents/${workflowPath}?ref=${base.sha}`, options],
    ])
  })

  it('rejects a workflow changed by the PR', async () => {
    mockMerge(Response.json({ ...workflow, sha: 'f'.repeat(40) }), Response.json(workflow))
    await expect(mergeHead(runner, 'installation')).rejects.toThrow('Untrusted review workflow')
  })

  it('rejects a workflow absent from the base or redirected at the merge', async () => {
    mockMerge(Response.json(workflow), new Response(null, { status: 404 }))
    await expect(mergeHead(runner, 'installation')).rejects.toThrow('404')
    mockMerge(Response.redirect('https://example.org'), Response.json(workflow))
    await expect(mergeHead(runner, 'installation')).rejects.toThrow('302')
  })

  it.each([
    { type: 'symlink' },
    { path: '.github/workflows/other.yml' },
    { target: 'other.yml' },
    { submodule_git_url: 'https://example.org/repo' },
    { sha: 'short' },
    { sha: undefined },
  ])('rejects invalid workflow metadata even if both responses match %j', async (invalid) => {
    const file = { ...workflow, ...invalid }
    mockMerge(Response.json(file), Response.json(file))
    await expect(mergeHead(runner, 'installation')).rejects.toThrow('Invalid review workflow file')
  })

  it.each([
    { sha: head.sha, parents: [base, head] },
    { sha: runner.sha },
    { sha: runner.sha, parents: [base] },
    { sha: runner.sha, parents: [base, head, head] },
    { sha: runner.sha, parents: [{ sha: 'short' }, head] },
    { sha: runner.sha, parents: [base, { sha: 'short' }] },
  ])('rejects malformed or unrelated merges %j', async (invalid) => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(Response.json(invalid))
    await expect(mergeHead(runner, 'installation')).rejects.toThrow('merge commit')
  })
})
