import * as v from 'valibot'
import type { AgentServiceRpc } from '#shared/api/agent-service.js'
import type { Runner } from '#shared/server/reviewer-auth.js'
import type { Github, PublishedFinding, ReviewResponse } from '#shared/server/reviewer-github.js'
import type { ReviewFinding, ReviewRun, ReviewSessionState } from '@kodama/agents/protocol'

const finding = v.strictObject({
  id: v.pipe(v.string(), v.regex(/^[a-f0-9]{64}$/)),
  path: v.pipe(v.string(), v.nonEmpty()),
  line: v.pipe(v.number(), v.safeInteger(), v.minValue(1)),
  side: v.picklist(['LEFT', 'RIGHT']),
  severity: v.picklist(['low', 'medium', 'high']),
  message: v.pipe(v.string(), v.trim(), v.nonEmpty()),
})
const command = v.variant('op', [
  v.strictObject({ op: v.literal('start') }),
  v.strictObject({ op: v.literal('turn'), turn: v.unknown() }),
  v.strictObject({ op: v.literal('progress'), phase: v.picklist(['initial', 'trace', 'sweep']) }),
  v.strictObject({ op: v.literal('finish'), findings: v.optional(v.array(finding)) }),
  v.strictObject({ op: v.literal('fail') }),
])

type Service = Pick<
  AgentServiceRpc,
  'reviewSession' | 'recordReview' | 'reviewSettings' | 'reviewTurn'
>
type Api = Pick<
  Github,
  'pull' | 'check' | 'ci' | 'history' | 'responses' | 'publish' | 'isAncestor'
>
type Dependencies = {
  verify: (token: string) => Promise<Runner>
  connect: (runner: Runner) => Promise<{ api: Api; head: () => Promise<string> }>
}

function json(value: unknown, status = 200) {
  return Response.json(value, { status, headers: { 'cache-control': 'private, no-store' } })
}

async function decisions(
  api: Api,
  head: string,
  history: PublishedFinding[],
  replies: ReviewResponse[],
) {
  const answers = new Map<string, string>()
  for (const reply of replies) {
    const body = reply.body.trim()
    if (/^(fixed|rejected|unresolved|deferred)\b/i.test(body)) answers.set(reply.id, body)
  }
  const comparisons = new Map<string, boolean>()
  async function ancestor(from: string, to: string) {
    if (from === to) return true
    const key = `${from}:${to}`
    const cached = comparisons.get(key)
    if (cached !== undefined) return cached
    const valid = await api.isAncestor(from, to)
    comparisons.set(key, valid)
    return valid
  }
  const findings: ReviewFinding[] = []
  for (const { id, head: source, path, line, severity, message } of new Map(
    history.map((item) => [item.id, item]),
  ).values()) {
    const item = { id, path, line, severity, message }
    const answer = answers.get(id) ?? ''
    const rejection = /^rejected\s+(.+)$/is.exec(answer)?.[1]?.trim()
    const fix = /^fixed\s+([a-f0-9]{40})\s+(.+)$/is.exec(answer)
    const commit = fix?.[1]?.toLowerCase()
    const evidence = fix?.[2]?.trim()
    if (rejection) findings.push({ ...item, state: 'rejected', evidence: rejection })
    else if (
      commit &&
      evidence &&
      commit !== source &&
      (await ancestor(source, commit)) &&
      (await ancestor(commit, head))
    ) {
      findings.push({ ...item, state: 'fixed', evidence })
    } else findings.push({ ...item, state: 'open' })
  }
  return findings
}

async function dispatch(
  input: v.InferOutput<typeof command>,
  runner: Runner,
  service: Service,
  connect: Dependencies['connect'],
) {
  const { runId, attempt, number, repositoryId, repository } = runner
  const key = { runId, attempt, number, repositoryId }
  async function read() {
    const state = await service.reviewSession({ ...key, op: 'read' })
    if (!state.active) throw new Error('Review session expired')
    return state
  }
  if (input.op === 'turn') {
    await read()
    return json(await service.reviewTurn(input.turn))
  }
  const { api, head: resolveHead } = await connect(runner)
  const pr = await api.pull()
  if (
    pr.number !== number ||
    String(pr.base.repo.id) !== repositoryId ||
    pr.head.repo?.id !== pr.base.repo.id ||
    pr.draft ||
    pr.state !== 'open' ||
    pr.user.type === 'Bot'
  )
    return json({ skipped: true })
  const head = pr.head.sha
  let session: ReviewSessionState
  if (input.op === 'start') {
    if ((await resolveHead()) !== head) return json({ skipped: true })
    session = await service.reviewSession({ ...key, op: 'start', head })
    if (!session.active) return json({ skipped: true })
  } else {
    session = await read()
    if (session.head !== head) return json({ error: 'stale' }, 409)
  }
  const { startedAt, lastCompletedHead } = session
  async function record(result: ReviewRun['result']) {
    const settings = await service.reviewSettings()
    await service.recordReview({
      repo: repository,
      number,
      title: pr.title,
      head,
      startedAt,
      updatedAt: new Date(Math.max(Date.now(), Date.parse(startedAt))).toISOString(),
      ...settings,
      result,
    })
    return settings
  }
  if (input.op === 'fail') {
    await service.reviewSession({ ...key, op: 'stop' })
    try {
      await record({ failed: true })
    } finally {
      await api.check(head, 'error', 'Review did not finish. Re-run the review job.')
    }
    return json({})
  }
  if (input.op === 'start') {
    await api.check(head, 'pending', 'Checking the pull request and responses')
    const previousHead = session.readyToPublish ? head : lastCompletedHead
    const ci = previousHead === head ? '' : await api.ci(head)
    const settings = await record({ phase: previousHead === head ? 'publish' : 'diff' })
    return json({ base: pr.base.sha, head, previousHead, ci, settings })
  }
  if (input.op === 'progress') {
    await record({ phase: input.phase })
    return json({})
  }
  const checkpoint = await service.reviewSession({
    ...key,
    op: 'publish',
    findings: input.findings,
  })
  if (!checkpoint.active) return json({ error: 'stale' }, 409)
  if (lastCompletedHead !== head) {
    if (!checkpoint.pending) return json({ error: 'missing_findings' }, 400)
    await record({ phase: 'publish' })
    await read()
    await api.publish({ head, findings: checkpoint.pending })
  }
  const history = await api.history()
  const delivered = new Map(history.map((item) => [item.id, item.head]))
  if (
    checkpoint.pending?.some((item) => delivered.get(item.id) !== head) ||
    checkpoint.delivered?.some((id) => !delivered.has(id))
  )
    throw new Error('Missing GitHub review comments')
  const findings = await decisions(api, head, history, history.length ? await api.responses() : [])
  const open = findings.filter((item) => item.state === 'open').length
  await read()
  const current = await api.pull()
  if (current.head.sha !== head || current.state !== 'open') return json({ error: 'stale' }, 409)
  await record({ findings })
  await api.check(
    head,
    open ? 'failure' : 'success',
    open
      ? `${open} of ${findings.length} findings still need a response`
      : `All ${findings.length} findings accounted for`,
  )
  await service.reviewSession({ ...key, op: 'complete', head, delivered: [...delivered.keys()] })
  return json({ open, total: findings.length })
}

export async function handleReview(
  request: Request,
  service: Service,
  dependencies: Dependencies,
): Promise<Response> {
  const token = /^Bearer (\S+)$/i.exec(request.headers.get('authorization') ?? '')?.[1]
  if (!token) return json({ error: 'unauthorized' }, 401)
  let runner: Runner
  try {
    runner = await dependencies.verify(token)
  } catch {
    return json({ error: 'forbidden' }, 403)
  }
  if (request.headers.get('content-type')?.split(';')[0] !== 'application/json')
    return json({ error: 'invalid_content_type' }, 415)
  const parsed = v.safeParse(command, await request.json().catch(() => null))
  if (!parsed.success) return json({ error: 'invalid_command' }, 400)
  try {
    return await dispatch(parsed.output, runner, service, dependencies.connect)
  } catch {
    console.error('Review command failed', {
      op: parsed.output.op,
      repository: runner.repository,
      number: runner.number,
      runId: runner.runId,
    })
    return json({ error: 'review_failed' }, 502)
  }
}
