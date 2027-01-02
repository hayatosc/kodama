import * as v from 'valibot'
import { reviewDelta } from '#shared/server/reviewer-delta.js'
import { compactMoves } from '#shared/server/reviewer-moves.js'
import type { AgentServiceRpc } from '#shared/api/agent-service.js'
import type { Runner } from '#shared/server/reviewer-auth.js'
import type { Github, PublishedFinding, ReviewResponse } from '#shared/server/reviewer-github.js'
import type {
  REVIEW_DIFF_BYTES,
  ReviewFinding,
  ReviewPatch,
  ReviewPrior,
  ReviewRun,
  ReviewSessionState,
} from '@kodama/agents/protocol'

const version = v.literal(1)
const nonce = v.pipe(v.string(), v.uuid())
const path = v.pipe(v.string(), v.nonEmpty(), v.maxLength(4096))
const line = v.pipe(v.number(), v.safeInteger(), v.minValue(1))
const patch = v.strictObject({ path, patch: v.string(), modified: v.boolean() })
const result = v.strictObject({
  text: v.pipe(v.string(), v.maxLength(33_000)),
  isError: v.optional(v.boolean()),
  headPath: v.optional(path),
  start: v.optional(line),
  end: v.optional(line),
})
const command = v.variant('op', [
  v.strictObject({ version, op: v.literal('start') }),
  v.strictObject({
    version,
    op: v.literal('diff'),
    nonce,
    base: v.pipe(v.string(), v.regex(/^[a-f0-9]{40}$/)),
    files: v.pipe(
      v.array(patch),
      v.check((files) => new Set(files.map((file) => file.path)).size === files.length),
    ),
  }),
  v.strictObject({
    version,
    op: v.literal('results'),
    nonce,
    results: v.pipe(v.array(result), v.maxLength(16)),
  }),
  v.strictObject({ version, op: v.literal('fail') }),
])

type Service = Pick<
  AgentServiceRpc,
  'reviewSession' | 'recordReview' | 'reviewSettings' | 'reviewStep'
>
type Api = Pick<
  Github,
  | 'pull'
  | 'check'
  | 'ci'
  | 'discussion'
  | 'changes'
  | 'mergeBase'
  | 'moves'
  | 'publish'
  | 'isAncestor'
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
  const comparisons = new Map<string, Promise<boolean>>()
  async function ancestor(from: string, to: string) {
    if (from === to) return true
    const key = `${from}:${to}`
    const cached = comparisons.get(key)
    if (cached !== undefined) return cached
    const valid = api.isAncestor(from, to)
    comparisons.set(key, valid)
    return valid
  }
  async function decide({
    id,
    head: source,
    path,
    line,
    severity,
    message,
  }: PublishedFinding): Promise<ReviewFinding> {
    const item = { id, path, line, severity, message }
    const answer = answers.get(id) ?? ''
    const rejection = /^rejected\s+(.+)$/is.exec(answer)?.[1]?.trim()
    const fix = /^fixed\s+([a-f0-9]{40})\s+(.+)$/is.exec(answer)
    const commit = fix?.[1]?.toLowerCase()
    const evidence = fix?.[2]?.trim()
    if (rejection) return { ...item, state: 'rejected', evidence: rejection }
    if (
      commit &&
      evidence &&
      commit !== source &&
      (await ancestor(source, commit)) &&
      (await ancestor(commit, head))
    ) {
      return { ...item, state: 'fixed', evidence }
    }
    return { ...item, state: 'open' }
  }
  const unique = [...new Map(history.map((item) => [item.id, item])).values()]
  const findings: ReviewFinding[] = []
  for (let i = 0; i < unique.length; i += 4)
    findings.push(...(await Promise.all(unique.slice(i, i + 4).map(decide))))
  return findings
}

async function previousFindings(api: Api, author: string, head: string) {
  const { history, replies } = await api.discussion(author)
  const prior = await decisions(api, head, history, replies)
  let bytes = 0
  const encoder = new TextEncoder()
  const sides = new Map(history.map(({ id, side }) => [id, side]))
  const context: ReviewPrior[] = []
  for (const item of prior.reverse()) {
    const side = sides.get(item.id)
    const entry = { ...item, ...(side && { side }) }
    const size = encoder.encode(JSON.stringify(entry)).length
    if (bytes + size > 256_000) continue
    bytes += size
    context.push(entry)
  }
  return context.reverse()
}

async function followUpChanges(
  api: Api,
  previous: string,
  base: string,
  head: string,
  paths: Set<string>,
) {
  const changes = await api.changes(previous, head)
  if (!changes) return undefined
  const absent = changes.filter(({ filename }) => !paths.has(filename))
  if (!absent.length) return changes
  if (
    absent.length === changes.length ||
    absent.some(({ status, previous_filename }) => status !== 'modified' || previous_filename)
  )
    return undefined
  const full = await api.changes(base, head)
  if (!full) return undefined
  const changedPaths = new Set(
    full.flatMap(({ filename, previous_filename }) =>
      previous_filename ? [filename, previous_filename] : [filename],
    ),
  )
  if (absent.some(({ filename }) => changedPaths.has(filename))) return undefined
  return changes.filter(({ filename }) => paths.has(filename))
}

const reviewBytes = 12_000_000 satisfies typeof REVIEW_DIFF_BYTES
const compactionBytes = 18_000_000

function oversized(files: ReviewPatch[], limit: number) {
  const encoder = new TextEncoder()
  let bytes = 2 + Math.max(0, files.length - 1)
  for (const file of files) {
    if (file.patch.length > limit - bytes) return true
    bytes += encoder.encode(JSON.stringify(file)).length
    if (bytes > limit) return true
  }
  return false
}

export async function reportTimeout(
  request: Request,
  service: Pick<Service, 'reviewSession'>,
  connect: (
    repo: Pick<Runner, 'repository' | 'repositoryId' | 'number' | 'runId'>,
  ) => Promise<Pick<Api, 'check'>>,
) {
  const id = v.pipe(v.string(), v.regex(/^[1-9]\d*$/))
  const key = v.parse(
    v.strictObject({ repositoryId: id, number: line, runId: id, attempt: id }),
    await request.json(),
  )
  const state = await service.reviewSession({ ...key, op: 'read' })
  if (state.timedOutRepo && !state.active) {
    const api = await connect({ ...key, repository: state.timedOutRepo })
    const latest = await service.reviewSession({ ...key, op: 'read' })
    if (!latest.active && latest.timedOutRepo === state.timedOutRepo)
      await api.check(latest.head, 'error', 'Review did not finish. Re-run the review job.')
  }
  return json({})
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
    session = await service.reviewSession({
      ...key,
      op: 'start',
      head,
      pull: { repo: repository, title: pr.title, base: pr.base.sha },
    })
    if (!session.active) return json({ skipped: true })
  } else {
    session = await read()
    if (session.head !== head) return json({ error: 'stale' }, 409)
  }
  const { startedAt, lastCompletedHead } = session
  let metrics = session.metrics
  const settings = session.settings ?? (await service.reviewSettings())
  async function record(result: ReviewRun['result']) {
    await service.recordReview({
      repo: repository,
      number,
      title: pr.title,
      head,
      startedAt,
      updatedAt: new Date(Math.max(Date.now(), Date.parse(startedAt))).toISOString(),
      ...settings,
      ...(metrics && { metrics }),
      result,
    })
  }
  const needsInference = !session.readyToPublish && !session.skipped && lastCompletedHead !== head
  const timedOut =
    needsInference &&
    session.inferenceDeadline !== undefined &&
    Date.now() >= session.inferenceDeadline
  if (input.op === 'fail' || timedOut) {
    await service.reviewSession({ ...key, op: 'stop' })
    try {
      await record({ failed: true })
    } finally {
      await service.reviewSession({ ...key, op: 'read' })
      await api.check(head, 'error', 'Review did not finish. Re-run the review job.')
    }
    await service.reviewSession({ ...key, op: 'stop', reported: true })
    return input.op === 'fail' ? json({}) : json({ error: 'review_timeout' }, 504)
  }
  if (session.base && session.base !== pr.base.sha) return json({ error: 'stale' }, 409)
  if (input.op === 'start') {
    await api.check(head, 'pending', 'Checking the pull request and responses')
    if (needsInference) {
      await record({ phase: 'diff' })
      const [ci, prior] = await Promise.all([
        api.ci(head),
        lastCompletedHead
          ? previousFindings(api, pr.user.login, head).catch(() => undefined)
          : undefined,
      ])
      const step = await service.reviewStep(key, {
        op: 'begin',
        settings,
        ci,
        ...(prior?.length && { prior }),
      })
      if (step.phase !== 'diff') throw new Error('Unexpected review step')
      return json({ base: pr.base.sha, head, nonce: step.nonce })
    }
  } else {
    const advance = async () => {
      if (input.op === 'results')
        return service.reviewStep(key, {
          op: 'results',
          nonce: input.nonce,
          results: input.results,
        })
      const { base, files, nonce } = input
      const changes =
        lastCompletedHead &&
        lastCompletedHead !== base &&
        session.lastCompletedBase &&
        (await api.mergeBase(session.lastCompletedBase, lastCompletedHead)) === base
          ? await followUpChanges(
              api,
              lastCompletedHead,
              base,
              head,
              new Set(files.map(({ path }) => path)),
            )
          : undefined
      const scoped = reviewDelta(files, changes)
      const moves =
        scoped.some((f) => !f.modified) &&
        files.some((f) => !f.modified && /^deleted file mode /mu.test(f.patch)) &&
        files.some((f) => !f.modified && /^new file mode /mu.test(f.patch)) &&
        !oversized(files, compactionBytes)
          ? await api.moves(head, pr.base.sha)
          : undefined
      const incremental = scoped !== files
      const review = moves?.length
        ? compactMoves(files, moves, scoped, incremental ? changes : undefined)
        : scoped
      if (oversized(review, reviewBytes)) return service.reviewStep(key, { op: 'oversized', nonce })
      return service.reviewStep(key, {
        op: 'diff',
        nonce,
        base,
        files: review,
        ...(incremental && { incremental: true }),
      })
    }
    const step = await advance()
    if (step.phase === 'diff') throw new Error('Unexpected diff request')
    metrics = step.metrics ?? metrics
    if (step.phase !== 'publish') {
      await record({ phase: step.phase })
      return json({ nonce: step.nonce, commands: step.commands })
    }
  }
  const checkpoint = await service.reviewSession({ ...key, op: 'publish' })
  if (!checkpoint.active) return json({ error: 'stale' }, 409)
  const { skipped } = checkpoint
  if (!skipped && lastCompletedHead !== head) {
    if (!checkpoint.pending) throw new Error('No staged findings')
    await record({ phase: 'publish' })
    await read()
    await api.publish({ head, findings: checkpoint.pending })
  }
  const { history, replies } = await api.discussion(pr.user.login)
  const delivered = new Map(history.map((item) => [item.id, item.head]))
  if (
    checkpoint.pending?.some((item) => delivered.get(item.id) !== head) ||
    checkpoint.delivered?.some((id) => !delivered.has(id))
  )
    throw new Error('Missing GitHub review comments')
  const findings = await decisions(api, head, history, replies)
  const open = findings.filter((item) => item.state === 'open').length
  const current = await api.pull()
  if (current.head.sha !== head || current.base.sha !== pr.base.sha || current.state !== 'open')
    return json({ error: 'stale' }, 409)
  await read()
  await record({ findings, ...(skipped && { skipped }) })
  await read()
  const responses = open
    ? `${open} of ${findings.length} findings still need a response`
    : `All ${findings.length} findings accounted for`
  await api.check(
    head,
    open ? 'failure' : 'success',
    skipped ? `Review skipped: diff too large.${open ? ` ${responses}` : ''}` : responses,
  )
  await service.reviewSession({
    ...key,
    op: 'complete',
    head,
    base: pr.base.sha,
    delivered: [...delivered.keys()],
  })
  return json({ done: true, open, total: findings.length, ...(skipped && { skipped: true }) })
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
  const body: unknown = await request.json().catch(() => null)
  if (!v.is(v.looseObject({ version }), body))
    return json({ error: 'unsupported_review_protocol', supported: 1 }, 400)
  const parsed = v.safeParse(command, body)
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
