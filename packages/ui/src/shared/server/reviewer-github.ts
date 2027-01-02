import * as v from 'valibot'

export type GithubOptions = {
  repository: string
  number: number
  token: string
  botLogin: string
  runId?: string
  fetch?: typeof globalThis.fetch
  apiUrl?: string
}

const sideSchema = v.picklist(['LEFT', 'RIGHT'])
const severitySchema = v.picklist(['low', 'medium', 'high'])

export type ReviewFinding = {
  id: string
  path: string
  line: number
  side: v.InferOutput<typeof sideSchema>
  severity: v.InferOutput<typeof severitySchema>
  message: string
  suggestion?: string
}
export type ReviewReport = { head: string; findings: ReviewFinding[] }
export type PublishedFinding = ReviewFinding & { head: string }
export type ReviewResponse = { id: string; head: string; body: string }
export type ReviewState = 'pending' | 'success' | 'failure' | 'error'
export type Github = ReturnType<typeof github>

const statusContext = 'kodama/review-responses'
const pageSize = 100
const batchSize = 25
const actor = v.looseObject({ login: v.string(), type: v.string() })
const repo = v.looseObject({ id: v.number() })
const pullSchema = v.looseObject({
  number: v.number(),
  title: v.string(),
  draft: v.boolean(),
  state: v.string(),
  user: actor,
  base: v.looseObject({ sha: v.string(), repo }),
  head: v.looseObject({ sha: v.string(), repo: v.nullable(repo) }),
})
export type Pull = v.InferOutput<typeof pullSchema>

const filename = v.pipe(v.string(), v.nonEmpty())
const count = v.pipe(v.number(), v.safeInteger(), v.minValue(0))
const otherStatuses = ['added', 'removed', 'modified', 'copied', 'changed'] as const
const changeSchema = v.object({
  filename,
  previous_filename: v.optional(filename),
  status: v.picklist([...otherStatuses, 'renamed']),
  additions: count,
  deletions: count,
  patch: v.nullish(v.string()),
  truncated: v.optional(v.literal(false)),
})
export type ReviewChange = v.InferOutput<typeof changeSchema>
const moveSchema = v.object({
  filename,
  previous_filename: filename,
  changes: count,
  patch: v.optional(v.string()),
})
export type ReviewMove = v.InferOutput<typeof moveSchema>
const pullFile = v.variant('status', [
  v.object({
    status: v.literal('renamed'),
    ...moveSchema.entries,
    truncated: v.optional(v.literal(false)),
  }),
  v.object({ status: v.picklist(otherStatuses), filename }),
])
const comparison = v.object({
  status: v.picklist(['ahead', 'identical']),
  merge_base_commit: v.object({ sha: v.string() }),
  truncated: v.optional(v.literal(false)),
  // GitHub caps comparisons at 300 files, so a list that reaches the cap may be incomplete.
  files: v.pipe(v.array(changeSchema), v.maxLength(299)),
})

function comparePath(previous: string, head: string) {
  if (![previous, head].every((sha) => /^[a-f0-9]{40}$/u.test(sha)))
    throw new Error('Expected full GitHub commit IDs')
  // Only commits are paginated. The first page includes the comparison's entire capped file list.
  return `/compare/${previous}...${head}?per_page=1`
}

const commentSchema = v.object({
  id: v.pipe(v.number(), v.safeInteger()),
  user: v.nullable(actor),
  author_association: v.optional(v.string()),
  in_reply_to_id: v.nullish(v.number()),
  body: v.string(),
  path: v.string(),
  side: v.nullish(sideSchema),
  line: v.nullish(v.number()),
  original_line: v.nullish(v.number()),
  original_commit_id: v.string(),
  commit_id: v.string(),
})
type Comment = v.InferOutput<typeof commentSchema>
const reviewSchema = v.object({
  user: v.nullable(actor),
  commit_id: v.nullish(v.string()),
  body: v.nullish(v.string()),
  state: v.string(),
})
const statuses = v.pipe(
  v.object({ statuses: v.array(v.object({ context: v.string(), state: v.string() })) }),
  v.transform(({ statuses }) => statuses.map(({ context, state }) => ({ name: context, state }))),
)
const checks = v.pipe(
  v.object({
    check_runs: v.array(
      v.object({ name: v.string(), conclusion: v.nullable(v.string()), status: v.string() }),
    ),
  }),
  v.transform(({ check_runs }) =>
    check_runs.map(({ name, conclusion, status }) => ({ name, state: conclusion ?? status })),
  ),
)

const priorities = { high: '🔴 **P1**', medium: '🟠 **P2**', low: '🔵 **P3**' } as const
const levels = ['high', 'medium', 'low'] as const

function findingOf(comment: Comment): PublishedFinding | undefined {
  const body = comment.body.replaceAll('\r\n', '\n')
  const marker = /\n\n<!-- review:([a-f0-9]{64}) -->$/u.exec(body)
  if (!marker?.[1]) return
  const id = marker[1]
  const severity = levels.find(
    (level) => body.startsWith(`${priorities[level]} `) || body.startsWith(`**${level}** `),
  )
  if (!severity) return
  const legacy = body.startsWith('**')
  const prefix = legacy ? `**${severity}**` : priorities[severity]
  const content = body.slice(prefix.length + 1, marker.index)
  const message = legacy ? content : content.replace(/\n\n```suggestion\n[^\n]+\n```$/u, '')
  if (!message.trim()) return
  const { side, path, original_line: line, original_commit_id: head } = comment
  if (!side || !line)
    throw new Error(`Missing original GitHub review anchor for comment ${comment.id}`)
  return { id, head, path, line, side, severity, message }
}

function inlineComment({ id, severity, message, path, line, side, suggestion }: ReviewFinding) {
  const replacement =
    side === 'RIGHT' && suggestion?.trim() && !/[\r\n]|```/u.test(suggestion)
      ? `\n\n\`\`\`suggestion\n${suggestion}\n\`\`\``
      : ''
  const body = `${priorities[severity]} ${message}${replacement}\n\n<!-- review:${id} -->`
  if (body.length > 65536) throw new Error(`Finding ${id} exceeds GitHub's comment size limit`)
  return { path, line, side, body }
}

function reviewSummary(batch: ReviewFinding[], footer: string) {
  const counts = levels.flatMap((level) => {
    const count = batch.filter(({ severity }) => severity === level).length
    return count ? [`${priorities[level]} × ${count}`] : []
  })
  const locations = new Map<string, { first: ReviewFinding; count: number }>()
  for (const item of batch) {
    const key = `${item.path}:${item.side === 'LEFT' ? '−' : ''}${item.line}`
    const group = locations.get(key)
    if (!group) locations.set(key, { first: item, count: 1 })
    else {
      group.count++
      if (levels.indexOf(item.severity) < levels.indexOf(group.first.severity)) group.first = item
    }
  }
  const overview = Array.from(locations, ([location, { first, count }]) => {
    const anchor = location.replaceAll('`', '').replace(/\s+/gu, ' ')
    const sentence = first.message.split(/(?<=[.!?])\s+|\n/u, 1)[0] ?? ''
    const summary = sentence.length > 240 ? `${sentence.slice(0, 237)}…` : sentence
    const more = count > 1 ? ` (+${count - 1} more here)` : ''
    return `${priorities[first.severity]} \`${anchor.length > 180 ? `…${anchor.slice(-179)}` : anchor}\` — ${summary}${more}`
  })
  return [
    batch.length === 1
      ? `> ${overview[0]}`
      : `### ${batch.length} inline findings · ${counts.join(' · ')}\n\n- ${overview.join('\n- ')}`,
    'Reply to **each** inline comment with `fixed <full-sha> <evidence>` or `rejected <reason>`.',
    footer,
  ].join('\n\n')
}

class GithubHttpError extends Error {
  status: number
  retryable: boolean

  constructor(status: number, operation: string, retryAfter: boolean) {
    const hint =
      status === 422
        ? 'verify the commit and changed-line anchors'
        : 'check the GitHub App installation, permissions and rate limits'
    super(`${operation} returned HTTP ${status}; ${hint}`)
    this.status = status
    this.retryable = status >= 500 && !retryAfter
  }
}

export function github({
  repository,
  number,
  token,
  botLogin,
  runId,
  fetch = globalThis.fetch,
  apiUrl = 'https://api.github.com',
}: GithubOptions) {
  const api = new URL(apiUrl)
  if (api.protocol !== 'https:' || api.username || api.password || api.search || api.hash)
    throw new Error('Expected an HTTPS GitHub API URL')
  if (
    !/^[\w-]+\/(?!\.{1,2}$)[\w.-]+$/u.test(repository) ||
    !Number.isSafeInteger(number) ||
    number < 1
  )
    throw new Error('Expected a GitHub repository and pull request number')
  const root = `${api.href.replace(/\/$/u, '')}/repos/${repository}`
  const pr = `/pulls/${number}`

  async function request(path: string, body?: unknown, signal?: AbortSignal) {
    const method = body === undefined ? 'GET' : 'POST'
    const operation = `GitHub ${method} ${path}`
    let response: Response
    try {
      response = await fetch(`${root}${path}`, {
        method,
        signal,
        redirect: 'manual',
        headers: {
          authorization: `Bearer ${token}`,
          accept: 'application/vnd.github+json',
          'user-agent': 'kodama-reviewer',
          'x-github-api-version': '2022-11-28',
          'content-type': 'application/json',
        },
        body: JSON.stringify(body),
      })
    } catch {
      throw new Error(`${operation} failed; check connectivity and retry`)
    }
    if (response.status !== 200 && !(method === 'POST' && response.status === 201)) {
      await response.body?.cancel().catch(() => undefined)
      throw new GithubHttpError(response.status, operation, response.headers.has('retry-after'))
    }
    return response
  }

  async function read<T>(path: string, schema: v.GenericSchema<unknown, T>, signal?: AbortSignal) {
    async function load() {
      signal?.throwIfAborted()
      const response = await request(path, undefined, signal)
      const data: unknown = await response.json()
      return { data, response }
    }
    const { data, response } = await load().catch(async (error: unknown) => {
      if (!signal || signal.aborted || (error instanceof GithubHttpError && !error.retryable))
        throw error
      await new Promise((resolve) => setTimeout(resolve, 250))
      return load()
    })
    const parsed = v.safeParse(schema, data)
    if (!parsed.success) throw new Error(`Unexpected GitHub response for ${path}`)
    return { data: parsed.output, link: response.headers.get('link') }
  }

  async function pages<T>(
    path: string,
    schema: v.GenericSchema<unknown, T[]>,
    cap = Infinity,
    signal?: AbortSignal,
  ) {
    const result: T[] = []
    for (let page = 1; (page - 1) * pageSize < cap; page++) {
      const { data, link } = await read(`${path}?per_page=${pageSize}&page=${page}`, schema, signal)
      result.push(...data)
      if (result.length === cap && !link?.includes('rel="next"')) return result
      if (result.length >= cap) break
      // Never forward installation credentials to a URL supplied by a Link header.
      if (link ? !link.includes('rel="next"') : data.length < pageSize) return result
    }
    throw new Error(`Incomplete GitHub list for ${path}`)
  }

  async function pull(): Promise<Pull> {
    return (await read(pr, pullSchema)).data
  }

  async function mergeBase(target: string, head: string): Promise<string | undefined> {
    try {
      const { data } = await read(
        comparePath(target, head),
        v.object({
          merge_base_commit: v.object({ sha: v.pipe(v.string(), v.regex(/^[a-f0-9]{40}$/)) }),
        }),
      )
      return data.merge_base_commit.sha
    } catch {
      return undefined
    }
  }

  async function changes(previous: string, head: string): Promise<ReviewChange[] | undefined> {
    try {
      const { data } = await read(comparePath(previous, head), comparison)
      if (data.merge_base_commit.sha === previous) return data.files
    } catch {
      return undefined
    }
  }

  async function moves(head: string, target: string): Promise<ReviewMove[] | undefined> {
    try {
      // Unlike commit comparisons, PR files can change between pages and stop at 3,000 files.
      const signal = AbortSignal.timeout(25_000)
      const files = await pages(`${pr}/files`, v.array(pullFile), 3000, signal)
      const { data: current } = await read(pr, pullSchema, signal)
      if (current.head.sha !== head || current.base.sha !== target || current.state !== 'open')
        return
      if (
        (files.length === 3000 || current.changed_files !== undefined) &&
        current.changed_files !== files.length
      )
        return
      if (new Set(files.map((file) => file.filename)).size !== files.length) return
      const result: ReviewMove[] = []
      for (const file of files) {
        if (file.status !== 'renamed') continue
        const { filename, previous_filename, changes, patch } = file
        result.push({ filename, previous_filename, changes, patch })
      }
      return result
    } catch {
      return undefined
    }
  }

  async function isAncestor(ancestor: string, descendant: string): Promise<boolean> {
    try {
      const { data } = await read(
        comparePath(ancestor, descendant),
        v.object({ status: v.picklist(['identical', 'ahead', 'behind', 'diverged']) }),
      )
      return data.status === 'identical' || data.status === 'ahead'
    } catch (error) {
      if (error instanceof GithubHttpError && error.status === 404) return false
      throw error
    }
  }

  async function ci(head: string) {
    async function summary(path: string, schema: typeof statuses | typeof checks) {
      try {
        const rows = await pages(`/commits/${encodeURIComponent(head)}/${path}`, schema)
        const outcomes = rows
          .filter(({ name }) => ![statusContext, 'kodama review'].includes(name.toLowerCase()))
          .map(({ name, state }) => `${name.replace(/\s+/gu, ' ').slice(0, 100)}: ${state}`)
          .join('; ')
        return outcomes.length > 1800
          ? `${outcomes.slice(0, 1800)}… (truncated)`
          : outcomes || 'none'
      } catch (error) {
        return error instanceof GithubHttpError && [401, 403, 404].includes(error.status)
          ? 'unavailable (check GitHub App read permissions)'
          : 'unavailable (GitHub request failed)'
      }
    }
    const [status, runs] = await Promise.all([
      summary('status', statuses),
      summary('check-runs', checks),
    ])
    return `Commit statuses: ${status}\nCheck runs: ${runs}`
  }

  function own(user: v.InferOutput<typeof actor> | null) {
    return user?.type === 'Bot' && user.login === botLogin
  }

  const comments = () => pages(`${pr}/comments`, v.array(commentSchema))

  function tagged(all: Comment[]) {
    return all.flatMap((comment) => {
      if (comment.in_reply_to_id != null || !own(comment.user)) return []
      const finding = findingOf(comment)
      return finding ? [{ comment, finding }] : []
    })
  }

  async function reviews(head: string) {
    return tagged(await comments())
      .filter(({ finding }) => finding.head === head)
      .map(({ comment }) => comment)
  }

  async function history(): Promise<PublishedFinding[]> {
    return tagged(await comments()).map(({ finding }) => finding)
  }

  async function discussion(
    author: string,
  ): Promise<{ history: PublishedFinding[]; replies: ReviewResponse[] }> {
    const all = await comments()
    const roots = new Map(tagged(all).map(({ comment, finding }) => [comment.id, finding]))
    const replies: ReviewResponse[] = []
    for (const reply of all) {
      if (!reply.in_reply_to_id || !reply.user || reply.user.login === botLogin) continue
      const parent = roots.get(reply.in_reply_to_id)
      if (!parent) continue
      if (
        reply.user.login === author ||
        ['OWNER', 'MEMBER', 'COLLABORATOR'].includes(reply.author_association ?? '')
      )
        replies.push({ id: parent.id, head: parent.head, body: reply.body })
    }
    return { history: Array.from(roots.values()), replies }
  }

  async function publish({ head, findings }: ReviewReport): Promise<void> {
    const run = runId
      ? ` · [View workflow run](https://github.com/${repository}/actions/runs/${runId})`
      : ''
    const footer = `Reviewed \`${head.slice(0, 7)}\`${run}`
    const emptyMarker = `<!-- kodama-review:empty:${head} -->`

    async function emptyPosted() {
      const existing = await pages(`${pr}/reviews`, v.array(reviewSchema))
      return existing.some(
        (review) =>
          own(review.user) &&
          review.commit_id === head &&
          review.state === 'COMMENTED' &&
          review.body?.trimEnd().endsWith(emptyMarker),
      )
    }

    async function postedIds() {
      return new Set((await history()).filter((item) => item.head === head).map(({ id }) => id))
    }

    async function submit(batch: ReviewFinding[]) {
      const current = await pull()
      if (current.head.sha !== head || current.state !== 'open')
        throw new Error(
          `Stale GitHub review for PR #${number}: pull request closed or head changed`,
        )
      const payload = {
        commit_id: head,
        event: 'COMMENT',
        body: batch.length
          ? reviewSummary(batch, footer)
          : `✅ **No new findings** in this revision.\n\n${footer}\n\n${emptyMarker}`,
        comments: batch.map(inlineComment),
      }
      try {
        const response = await request(`${pr}/reviews`, payload)
        await response.body?.cancel()
      } catch (failure) {
        // The write may have succeeded even if its response was lost. Never blindly replay a POST.
        if (!batch.length) {
          if (await emptyPosted()) return
        } else {
          const confirmed = await postedIds()
          if (batch.every(({ id }) => confirmed.has(id))) return
        }
        throw failure
      }
    }

    if (!findings.length) {
      if (!(await emptyPosted())) await submit([])
      return
    }
    const existing = await postedIds()
    const missing = findings.filter(({ id }) => !existing.has(id))
    for (let start = 0; start < missing.length; start += batchSize)
      await submit(missing.slice(start, start + batchSize))
  }

  async function check(head: string, state: ReviewState, description: string): Promise<void> {
    const response = await request(`/statuses/${encodeURIComponent(head)}`, {
      context: statusContext,
      state,
      description: Array.from(description).slice(0, 140).join(''),
    })
    await response.body?.cancel()
  }

  return {
    pull,
    ci,
    publish,
    check,
    reviews,
    history,
    discussion,
    isAncestor,
    changes,
    mergeBase,
    moves,
  }
}
