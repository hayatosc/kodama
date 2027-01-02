import { expect, it } from 'vite-plus/test'
import { github, type ReviewFinding } from './reviewer-github.js'

const head = 'a'.repeat(40)
const prior = 'b'.repeat(40)
const bot = { login: 'kodama-reviewer[bot]', type: 'Bot' }
const author = { login: 'author', type: 'User' }
const pull = {
  number: 12,
  title: 'Change count',
  state: 'open',
  draft: false,
  user: author,
  head: { sha: head, repo: { id: 22 } },
  base: { sha: prior, repo: { id: 22 } },
  extra: 'unmodified',
}
const root = 'https://api.github.com/repos/team/project'
const json = (data: unknown, more = false) =>
  Response.json(data, {
    headers: more ? { link: '<https://other.example/?page=2>; rel="next"' } : {},
  })

function fixture(...responses: (Response | Error)[]) {
  const calls: Request[] = []
  const api = github({
    repository: 'team/project',
    number: 12,
    token: 'installation-token',
    botLogin: bot.login,
    runId: '345',
    fetch: async (input, init) => {
      calls.push(new Request(input, init))
      const response = responses.shift()
      if (!response) throw new Error('Unexpected GitHub request')
      if (response instanceof Error) throw response
      return response
    },
  })
  const posts = () => calls.filter((request) => request.method === 'POST')
  const bodies = () => Promise.all(posts().map((request) => request.json()))
  return { api, calls, posts, bodies }
}

function finding(index: number): ReviewFinding {
  return {
    id: index.toString(16).padStart(64, '0'),
    severity: 'low',
    side: 'RIGHT',
    path: 'count.js',
    line: 2,
    message: `Issue ${index}`,
  }
}
function inline({ path, line, side, message, severity, id }: ReviewFinding) {
  const badge = { high: '🔴 **P1**', medium: '🟠 **P2**', low: '🔵 **P3**' }[severity]
  return { path, line, side, body: `${badge} ${message}\n\n<!-- review:${id} -->` }
}
function comment(id: number, item = finding(id)) {
  return {
    id,
    ...inline(item),
    original_line: item.line,
    user: bot,
    original_commit_id: head,
    commit_id: head,
  }
}

it('returns the raw pull request and never redirects the installation token', async () => {
  const { api, calls } = fixture(json(pull), Response.redirect('https://other.example/'))
  expect(await api.pull()).toEqual(pull)
  await expect(api.pull()).rejects.toThrow('HTTP 302')
  expect(calls).toHaveLength(2)
  for (const call of calls) {
    expect(call.url).toBe(`${root}/pulls/12`)
    expect(call.headers.get('authorization')).toBe('Bearer installation-token')
    expect(call.redirect).toBe('manual')
  }
})

it('summarizes paginated check runs and statuses without self, logs, or following Link URLs', async () => {
  const { api, calls } = fixture(
    json(
      {
        statuses: [
          { context: 'build', state: 'success', description: 'private details' },
          { context: 'kodama/review-responses', state: 'pending' },
        ],
      },
      true,
    ),
    json(
      {
        check_runs: [
          { name: 'Kodama review', status: 'in_progress', conclusion: null },
          {
            name: 'test',
            status: 'completed',
            conclusion: 'failure',
            output: { text: 'private logs' },
          },
        ],
      },
      true,
    ),
    json({ statuses: [{ context: 'preview', state: 'failure' }] }),
    json({ check_runs: [{ name: 'lint', status: 'queued', conclusion: null }] }),
  )
  expect(await api.ci(head)).toBe(
    'Commit statuses: build: success; preview: failure\nCheck runs: test: failure; lint: queued',
  )
  expect(calls.map(({ url }) => url).sort()).toEqual(
    ['status', 'check-runs']
      .flatMap((name) =>
        [1, 2].map((page) => `${root}/commits/${head}/${name}?per_page=100&page=${page}`),
      )
      .sort(),
  )
})

it('keeps available CI results bounded and reports missing permissions explicitly', async () => {
  const { api } = fixture(
    new Response(null, { status: 403 }),
    json({
      check_runs: Array.from({ length: 80 }, () => ({
        name: 'lint'.repeat(50),
        status: 'completed',
        conclusion: 'success',
      })),
    }),
  )
  const result = await api.ci(head)
  expect(result).toContain('Commit statuses: unavailable')
  expect(result).toContain('permissions')
  expect(result).toContain('Check runs: lint')
  expect(result).toContain('truncated')
  expect(result.length).toBeLessThan(2000)
})

it('updates only the review-responses status on the requested commit', async () => {
  const states = ['pending', 'success', 'failure', 'error'] as const
  const { api, posts, bodies } = fixture(...states.map(() => new Response(null, { status: 201 })))
  for (const state of states) await api.check(head, state, 'x'.repeat(200))
  expect(posts().map(({ url }) => url)).toEqual(states.map(() => `${root}/statuses/${head}`))
  expect(await bodies()).toEqual(
    states.map((state) => ({
      context: 'kodama/review-responses',
      state,
      description: 'x'.repeat(140),
    })),
  )
})

it('resolves the previous merge base even for diverged commits and treats unverified bases as unknown', async () => {
  const base = 'c'.repeat(40)
  const { api } = fixture(
    json({ status: 'diverged', merge_base_commit: { sha: base } }),
    json({ merge_base_commit: { sha: 'invalid' } }),
    new Error('unavailable'),
  )
  expect(await api.mergeBase(prior, head)).toBe(base)
  expect(await api.mergeBase(prior, head)).toBeUndefined()
  expect(await api.mergeBase(prior, head)).toBeUndefined()
})

it('compares ancestor to descendant and distinguishes a missing commit from an API error', async () => {
  const { api, calls } = fixture(
    ...['identical', 'ahead', 'behind', 'diverged'].map((status) => json({ status })),
    new Response(null, { status: 404 }),
    new Response(null, { status: 403 }),
  )
  for (const result of [true, true, false, false, false])
    expect(await api.isAncestor(prior, head)).toBe(result)
  await expect(api.isAncestor(prior, head)).rejects.toThrow('HTTP 403')
  await expect(api.isAncestor('short', head)).rejects.toThrow('full')
  expect(calls.map(({ url }) => url)).toEqual(
    Array(6).fill(`${root}/compare/${prior}...${head}?per_page=1`),
  )
})

it('reads changed files on the first comparison page only with a verified merge base', async () => {
  const files = [
    {
      filename: 'count.js',
      status: 'modified',
      additions: 1,
      deletions: 0,
      patch: '@@ -0,0 +1 @@\n+x',
    },
    { filename: 'new', previous_filename: 'old', status: 'renamed', additions: 0, deletions: 0 },
  ]
  const ahead = { status: 'ahead', merge_base_commit: { sha: prior }, files }
  const { api, calls } = fixture(
    json(ahead, true),
    json({ ...ahead, status: 'identical', files: [] }),
  )
  expect(await api.changes(prior, head)).toEqual(files)
  expect(await api.changes(prior, prior)).toEqual([])
  expect(await api.changes('../invalid', head)).toBeUndefined()
  expect(calls.map(({ url }) => url)).toEqual([
    `${root}/compare/${prior}...${head}?per_page=1`,
    `${root}/compare/${prior}...${prior}?per_page=1`,
  ])
  for (const failure of [
    json({ ...ahead, status: 'behind' }),
    json({ ...ahead, status: 'diverged' }),
    json({ ...ahead, merge_base_commit: { sha: head } }),
    json({ ...ahead, files: Array(300).fill(files[0]) }),
    json({ ...ahead, truncated: true }),
    json({ ...ahead, files: [{ ...files[0], truncated: true }] }),
    json({ ...ahead, files: undefined }),
    new Response(null, { status: 403 }),
    new Error('offline'),
  ])
    expect(await fixture(failure).api.changes(prior, head)).toBeUndefined()
})

it('reads only renames across PR file pages and rechecks the pull after the last page', async () => {
  const move = { filename: 'new', previous_filename: 'old', changes: 0 }
  const edited = { filename: 'b', previous_filename: 'a', changes: 1, patch: '@@ -0,0 +1 @@\n+x' }
  const { api, calls } = fixture(
    json(
      [
        { ...move, status: 'renamed' },
        { status: 'modified', filename: 'other' },
      ],
      true,
    ),
    json([{ ...edited, status: 'renamed', extra: true }]),
    json({ ...pull, changed_files: 3 }),
  )
  expect(await api.moves(head, prior)).toEqual([move, edited])
  expect(calls.map(({ url }) => url)).toEqual([
    `${root}/pulls/12/files?per_page=100&page=1`,
    `${root}/pulls/12/files?per_page=100&page=2`,
    `${root}/pulls/12`,
  ])
})

it.each([new Error('offline'), new Response(null, { status: 503 })])(
  'retries a transient move page once',
  async (failure) => {
    const { api, calls } = fixture(failure, json([]), json({ ...pull, changed_files: 0 }))
    expect(await api.moves(head, prior)).toEqual([])
    expect(calls).toHaveLength(3)
    expect(calls[0]?.url).toBe(calls[1]?.url)
    const denied = fixture(new Response(null, { status: 403 }))
    expect(await denied.api.moves(head, prior)).toBeUndefined()
    expect(denied.calls).toHaveLength(1)
  },
)

it('bounds retries across failed bodies and respects explicit backoff', async () => {
  const broken = new ReadableStream({
    start(controller) {
      controller.error(new Error('broken'))
    },
  })
  const transient = fixture(new Response(broken, { status: 503 }), json([]), json(pull))
  expect(await transient.api.moves(head, prior)).toEqual([])
  const truncated = fixture(new Response('['), new Error('offline'))
  expect(await truncated.api.moves(head, prior)).toBeUndefined()
  expect(truncated.calls).toHaveLength(2)
  const busy = fixture(new Response(null, { status: 503, headers: { 'retry-after': '60' } }))
  expect(await busy.api.moves(head, prior)).toBeUndefined()
  expect(busy.calls).toHaveLength(1)
})

it('does not use stale, incomplete or malformed PR file lists', async () => {
  const file = { status: 'renamed', filename: 'new', previous_filename: 'old', changes: 1 }
  for (const responses of [
    [json([file]), json({ ...pull, head: pull.base })],
    [json([file]), json({ ...pull, base: pull.head })],
    [json([file]), json({ ...pull, changed_files: 2 })],
    [json([file, file]), json(pull)],
    [json([{ ...file, previous_filename: undefined }]), json(pull)],
    [json([file], true), new Error('offline')],
  ])
    expect(await fixture(...responses).api.moves(head, prior)).toBeUndefined()
})

it.each([undefined, 3000, 3001])(
  'verifies the 3,000-file boundary against a PR count of %s',
  async (changed_files) => {
    const pages = Array.from({ length: 30 }, (_, page) =>
      json(Array.from({ length: 100 }, (_, i) => ({ filename: `${page}/${i}`, status: 'added' }))),
    )
    const { api, calls } = fixture(...pages, json({ ...pull, changed_files }))
    expect(await api.moves(head, prior)).toEqual(changed_files === 3000 ? [] : undefined)
    expect(calls).toHaveLength(31)
  },
)

it('publishes every missing inline finding in batches, including same-line, low and deleted-line findings', async () => {
  const items = Array.from({ length: 26 }, (_, i) => finding(i))
  const deletion: ReviewFinding = { ...finding(26), severity: 'high', side: 'LEFT' }
  const { api, posts, bodies } = fixture(
    json(
      [
        { ...comment(1), user: { login: 'github-actions[bot]', type: 'Bot' } },
        { ...comment(2), user: { login: bot.login, type: 'User' } },
        { ...comment(3), original_commit_id: prior },
        { ...comment(4), in_reply_to_id: 1 },
      ],
      true,
    ),
    json([comment(0)]),
    json(pull),
    json({}),
    json(pull),
    json({}),
  )
  await api.publish({ head, findings: [...items, deletion] })
  expect(posts().map(({ url }) => url)).toEqual([
    `${root}/pulls/12/reviews`,
    `${root}/pulls/12/reviews`,
  ])
  const review = {
    event: 'COMMENT',
    commit_id: head,
    body: expect.stringContaining('fixed <full-sha> <evidence>'),
  }
  const payloads = await bodies()
  expect(payloads).toEqual([
    { ...review, comments: items.slice(1).map(inline) },
    { ...review, comments: [inline(deletion)] },
  ])
  expect(payloads[0]).toMatchObject({ body: expect.stringContaining('rejected <reason>') })
})

it('summarizes each location once and keeps suggestions separate from the tracked messages', async () => {
  const issue: ReviewFinding = {
    ...finding(2),
    severity: 'high',
    message: 'The first item is skipped. Restore `slice(0, limit)`.',
    suggestion: '  return items.slice(0, limit)',
  }
  const deleted: ReviewFinding = {
    ...finding(3),
    side: 'LEFT',
    severity: 'medium',
    suggestion: 'bad',
  }
  const invalid = { ...finding(4), suggestion: 'multiple\nlines' }
  const findings = [finding(1), issue, deleted, invalid]
  const { api, bodies } = fixture(json([]), json(pull), json({}))
  await api.publish({ head, findings })
  const body = `🔴 **P1** ${issue.message}\n\n\`\`\`suggestion\n  return items.slice(0, limit)\n\`\`\`\n\n<!-- review:${issue.id} -->`
  const [payload] = await bodies()
  expect(payload).toMatchObject({
    body: expect.stringContaining(
      '### 4 inline findings · 🔴 **P1** × 1 · 🟠 **P2** × 1 · 🔵 **P3** × 2',
    ),
    comments: [inline(finding(1)), { ...inline(issue), body }, inline(deleted), inline(invalid)],
  })
  expect(payload).toMatchObject({
    body: expect.stringContaining('`count.js:2` — The first item is skipped. (+2 more here)'),
  })
  expect(payload).toMatchObject({
    body: expect.stringContaining(
      '[View workflow run](https://github.com/team/project/actions/runs/345)',
    ),
  })
  const saved = { ...comment(2, issue), body: body.replaceAll('\n', '\r\n') }
  const retry = fixture(json([saved]), json([saved]))
  expect(await retry.api.history()).toEqual([
    { ...finding(2), severity: issue.severity, message: issue.message, head },
  ])
  await retry.api.publish({ head, findings: [issue] })
  expect(retry.posts()).toHaveLength(0)
})

it('checks for a stale or closed head immediately before each batch', async () => {
  const findings = Array.from({ length: 26 }, (_, i) => finding(i))
  const { api, posts } = fixture(json([]), json(pull), json({}), json({ ...pull, head: pull.base }))
  await expect(api.publish({ head, findings })).rejects.toThrow('Stale')
  expect(posts()).toHaveLength(1)
  const closed = fixture(json([]), json({ ...pull, state: 'closed' }))
  await expect(closed.api.publish({ head, findings })).rejects.toThrow('Stale')
  expect(closed.posts()).toHaveLength(0)
})

it('reconciles lost writes and repeated runs by the exact trusted marker, never by location', async () => {
  const report = { head, findings: [finding(1), finding(2)] }
  const saved = [comment(1), comment(2)]
  const { api, posts } = fixture(
    json([]),
    json(pull),
    new Error('offline'),
    json(saved),
    json(saved),
  )
  await api.publish(report)
  await api.publish(report)
  expect(posts()).toHaveLength(1)
})

it('surfaces unconfirmed failures and retries only remaining findings, not a summary', async () => {
  const report = { head, findings: [finding(1), finding(2)] }
  const { api, bodies } = fixture(
    json([]),
    json(pull),
    new Response(null, { status: 422 }),
    json([comment(1)]),
    json([comment(1)]),
    json(pull),
    json({}),
  )
  await expect(api.publish(report)).rejects.toThrow(/HTTP 422.*anchors/)
  await api.publish(report)
  expect(await bodies()).toMatchObject([
    { comments: report.findings.map(inline) },
    {
      body: expect.stringContaining('> 🔵 **P3** `count.js:2` — Issue 2'),
      comments: [inline(finding(2))],
    },
  ])
})

it('fails explicitly rather than truncating an oversized finding or dropping its marker', async () => {
  const { api, posts } = fixture(json([]), json(pull))
  const oversized = { ...finding(1), message: 'x'.repeat(65536) }
  await expect(api.publish({ head, findings: [oversized] })).rejects.toThrow(oversized.id)
  expect(posts()).toHaveLength(0)
})

it('publishes an empty result exactly once, including a lost response and untrusted lookalikes', async () => {
  const body = `0 findings\n\n<!-- kodama-review:empty:${head} -->`
  const review = { body, commit_id: head, state: 'COMMENTED', user: bot }
  const { api, bodies } = fixture(
    json([
      { ...review, user: author },
      { ...review, commit_id: prior },
      { ...review, state: 'PENDING' },
    ]),
    json(pull),
    new Error('lost'),
    json([review]),
    json([], true),
    json([review]),
  )
  await api.publish({ head, findings: [] })
  await api.publish({ head, findings: [] })
  expect(await bodies()).toEqual([
    {
      event: 'COMMENT',
      commit_id: head,
      body: `✅ **No new findings** in this revision.\n\nReviewed \`aaaaaaa\` · [View workflow run](https://github.com/team/project/actions/runs/345)\n\n<!-- kodama-review:empty:${head} -->`,
      comments: [],
    },
  ])
})

it('recovers original anchors and only authorized direct replies across all heads and pages', async () => {
  const old: ReviewFinding = {
    ...finding(1),
    side: 'LEFT',
    message: `Line one\n\n<!-- review:${finding(4).id} -->\nMore context`,
  }
  const original = {
    ...comment(101, old),
    original_commit_id: prior,
    line: null,
    body: `**low** ${old.message}\n\n<!-- review:${old.id} -->`.replaceAll('\n', '\r\n'),
  }
  const current = comment(102, finding(2))
  const reply = {
    ...comment(103),
    in_reply_to_id: original.id,
    user: author,
    body: 'rejected reason',
  }
  const member = {
    ...reply,
    id: 104,
    in_reply_to_id: current.id,
    user: { login: 'staff', type: 'User' },
    author_association: 'MEMBER',
    body: `fixed ${head} test`,
  }
  const pages = (): [Response, Response] => [
    json(
      [original, current, { ...comment(105), user: author }, { ...comment(106), body: 'untagged' }],
      true,
    ),
    json([
      reply,
      member,
      { ...member, id: 107, author_association: 'OWNER' },
      { ...member, id: 108, author_association: 'COLLABORATOR' },
      { ...member, id: 109, user: bot },
      { ...member, id: 110, author_association: 'CONTRIBUTOR' },
      { ...member, id: 111, in_reply_to_id: 105 },
      { ...member, id: 112, in_reply_to_id: 106 },
      { ...member, id: 113, in_reply_to_id: member.id },
      { ...member, id: 114, user: null },
    ]),
  ]
  const { api } = fixture(...pages(), ...pages(), ...pages())
  const history = await api.history()
  expect(history).toEqual([
    { ...old, head: prior },
    { ...finding(2), head },
  ])
  expect(await api.reviews(prior)).toEqual([original])
  expect(await api.reviews(head)).toEqual([current])
  const single = fixture(...pages())
  expect(await single.api.discussion(author.login)).toEqual({
    history,
    replies: [
      { id: old.id, head: prior, body: reply.body },
      ...Array.from({ length: 3 }, () => ({ id: finding(2).id, head, body: member.body })),
    ],
  })
  expect(single.calls.map(({ url }) => url)).toEqual(
    [1, 2].map((page) => `${root}/pulls/12/comments?per_page=100&page=${page}`),
  )
})
