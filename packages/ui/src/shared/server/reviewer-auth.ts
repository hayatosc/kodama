import { env } from 'cloudflare:workers'
import { createRemoteJWKSet, importPKCS8, jwtVerify, SignJWT } from 'jose'
import { isRecord } from '#shared/lib/record.js'

export type ReviewerConfig = {
  appId: string
  privateKey: string
  repositoryIds: readonly string[]
}

export function reviewerConfig(): ReviewerConfig {
  return {
    appId: env.REVIEWER_GITHUB_APP_ID ?? '',
    privateKey: env.REVIEWER_GITHUB_APP_PRIVATE_KEY?.trim() ?? '',
    repositoryIds: (env.REVIEWER_REPOSITORY_IDS ?? '')
      .split(',')
      .map((id) => id.trim())
      .filter(Boolean),
  }
}

export type Runner = {
  repository: string
  repositoryId: string
  number: number
  sha: string
  runId: string
  attempt: string
  event: 'pull_request' | 'pull_request_review_comment'
}

export type AppAccess = { token: string; botLogin: string }

const issuer = 'https://token.actions.githubusercontent.com'
const keys = createRemoteJWKSet(new URL(`${issuer}/.well-known/jwks`))
const workflowPath = '.github/workflows/review.yml'

function isId(value: unknown): value is string {
  return (
    typeof value === 'string' && /^[1-9]\d*$/.test(value) && Number.isSafeInteger(Number(value))
  )
}

function isSha(value: unknown): value is string {
  return typeof value === 'string' && /^[a-f0-9]{40}$/.test(value)
}

function requireConfig(config: ReviewerConfig): void {
  if (
    !isId(config.appId) ||
    !config.privateKey ||
    !config.repositoryIds.length ||
    !config.repositoryIds.every(isId)
  )
    throw new Error('Reviewer is not configured')
  if (!config.privateKey.startsWith('-----BEGIN PRIVATE KEY-----'))
    throw new Error('REVIEWER_GITHUB_APP_PRIVATE_KEY requires an unencrypted PKCS#8 PEM')
}

export async function verifyRunner(token: string, config: ReviewerConfig): Promise<Runner> {
  requireConfig(config)
  const { payload } = await jwtVerify(token, keys, {
    algorithms: ['RS256'],
    issuer,
    audience: 'https://kodama.hayatosc.dev/api/reviewer',
    requiredClaims: ['exp'],
    maxTokenAge: '10m',
  })
  const { repository, repository_id, event_name, sha, run_id, run_attempt } = payload
  const ref = typeof payload.ref === 'string' ? payload.ref : ''
  const pull = /^refs\/pull\/([1-9]\d*)\/merge$/.exec(ref)?.[1]
  if (
    (event_name !== 'pull_request' && event_name !== 'pull_request_review_comment') ||
    typeof repository !== 'string' ||
    !/^[\w-]+\/(?!\.{1,2}$)[\w.-]+$/u.test(repository) ||
    !isId(repository_id) ||
    !config.repositoryIds.includes(repository_id) ||
    !isId(pull) ||
    !isSha(sha) ||
    payload.workflow_ref !== `${repository}/${workflowPath}@${ref}` ||
    payload.workflow_sha !== sha ||
    (payload.job_workflow_ref !== undefined && payload.job_workflow_ref !== payload.workflow_ref) ||
    (payload.job_workflow_sha !== undefined && payload.job_workflow_sha !== sha) ||
    payload.runner_environment !== 'github-hosted' ||
    !isId(run_id) ||
    !isId(run_attempt)
  )
    throw new Error('Untrusted review runner')

  return {
    repository,
    repositoryId: repository_id,
    number: Number(pull),
    sha,
    runId: run_id,
    attempt: run_attempt,
    event: event_name,
  }
}

async function github(
  path: string,
  token: string,
  body?: unknown,
): Promise<Record<string, unknown>> {
  const response = await fetch(`https://api.github.com${path}`, {
    redirect: 'manual',
    headers: {
      authorization: `Bearer ${token}`,
      accept: 'application/vnd.github+json',
      'user-agent': 'kodama-reviewer',
      'content-type': 'application/json',
    },
    ...(body ? { method: 'POST', body: JSON.stringify(body) } : {}),
  })
  if (!response.ok) throw new Error(`GitHub request failed (${response.status})`)
  const data: unknown = await response.json()
  if (!isRecord(data)) throw new Error('Invalid GitHub response')
  return data
}

// Cache only completed requests: Workers cannot share pending fetches across requests.
const installations = new Map<string, { access: AppAccess; expires: number }>()

export async function appAccess(
  runner: Pick<Runner, 'repository' | 'repositoryId'>,
  config: ReviewerConfig,
): Promise<AppAccess> {
  requireConfig(config)
  if (!config.repositoryIds.includes(runner.repositoryId)) throw new Error('Untrusted repository')
  const key = `${config.appId}:${runner.repositoryId}`
  const cached = installations.get(key)
  if (cached && cached.expires > Date.now() + 60_000) return cached.access

  const now = Math.floor(Date.now() / 1000)
  const jwt = await new SignJWT()
    .setProtectedHeader({ alg: 'RS256' })
    .setIssuer(config.appId)
    .setIssuedAt(now - 60)
    .setExpirationTime(now + 540)
    .sign(await importPKCS8(config.privateKey, 'RS256'))
  const { id, app_id, app_slug } = await github(`/repos/${runner.repository}/installation`, jwt)
  if (
    typeof id !== 'number' ||
    !Number.isSafeInteger(id) ||
    id < 1 ||
    app_id !== Number(config.appId) ||
    typeof app_slug !== 'string' ||
    !/^[a-zA-Z0-9-]+$/.test(app_slug)
  )
    throw new Error('Invalid GitHub App installation')

  const { token, expires_at } = await github(`/app/installations/${id}/access_tokens`, jwt, {
    repository_ids: [Number(runner.repositoryId)],
    permissions: { contents: 'read', checks: 'read', statuses: 'write', pull_requests: 'write' },
  })
  const expires = typeof expires_at === 'string' ? Date.parse(expires_at) : NaN
  if (typeof token !== 'string' || !token || !(expires > Date.now()))
    throw new Error('Invalid GitHub App token')

  const access = { token, botLogin: `${app_slug}[bot]` }
  if (installations.size >= 64) {
    const oldest = installations.keys().next().value
    if (oldest) installations.delete(oldest)
  }
  installations.set(key, { access, expires })
  return access
}

async function workflowBlob(repository: string, ref: string, token: string): Promise<string> {
  const file = await github(`/repos/${repository}/contents/${workflowPath}?ref=${ref}`, token)
  if (
    file.type !== 'file' ||
    file.path !== workflowPath ||
    'target' in file ||
    'submodule_git_url' in file ||
    !isSha(file.sha)
  )
    throw new Error('Invalid review workflow file')
  return file.sha
}

export async function mergeHead(runner: Runner, token: string): Promise<string> {
  const { sha, parents } = await github(
    `/repos/${runner.repository}/git/commits/${runner.sha}`,
    token,
  )
  if (
    sha !== runner.sha ||
    !Array.isArray(parents) ||
    parents.length !== 2 ||
    !isRecord(parents[0]) ||
    !isSha(parents[0].sha) ||
    !isRecord(parents[1]) ||
    !isSha(parents[1].sha)
  )
    throw new Error('Invalid pull request merge commit')

  // The OIDC workflow path alone does not prove the PR left the workflow unchanged.
  const [mergeWorkflow, baseWorkflow] = await Promise.all([
    workflowBlob(runner.repository, runner.sha, token),
    workflowBlob(runner.repository, parents[0].sha, token),
  ])
  if (mergeWorkflow !== baseWorkflow) throw new Error('Untrusted review workflow')
  return parents[1].sha
}
