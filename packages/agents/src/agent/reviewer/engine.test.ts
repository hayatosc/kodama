import type { AssistantMessage, Message, ToolCall } from '@earendil-works/pi-ai'
import { beforeEach, expect, it, vi } from 'vite-plus/test'
import type { ReviewPatch } from '../../protocol.ts'
import { reviewParts } from './diff.ts'
import { runReview } from './engine.ts'

type Options = Parameters<typeof runReview>[0]
const base = 'a'.repeat(40)
const head = 'b'.repeat(40)
const count = {
  path: 'count.js',
  patch: '@@ -1 +1 @@\nL1 -const count = 1\nR1 +const count = 2\n',
  modified: true,
}
const added = (path: string, size: number, value = 'a'): ReviewPatch => ({
  path,
  modified: false,
  patch:
    `@@ -0,0 +1,${size} @@\n` +
    Array.from({ length: size }, (_, i) => `R${i + 1} +${value}\n`).join(''),
})
const finding = { path: 'count.js', line: 1, side: 'RIGHT', severity: 'low', message: 'New count' }
const file = (file: string) => ({
  file,
  risks: [{ risk: 'zero count', settled: `${file}:1` }],
  untested: '-',
  text_and_structure: '-',
})
const suspects = Array.from({ length: 16 }, (_, i) => ({
  place: 'count.js:1',
  failure: `case ${i}`,
  checked: 'other.js:1',
  outcome: 'prevented',
}))
let id = 0
const progress = vi.fn<Options['progress']>(async () => {})
const headRead = { text: '1: const count = 2\n', headPath: 'count.js', start: 1, end: 1 }
const lookup = vi.fn<Options['lookup']>(async () => headRead)

beforeEach(() => {
  id = 0
  progress.mockClear()
  lookup.mockClear()
})

const call = (name: string, args: ToolCall['arguments'] = {}): ToolCall => ({
  type: 'toolCall',
  id: `tool-${id++}`,
  name,
  arguments: args,
})
const tokens = { input: 1, output: 1, cacheRead: 0, cacheWrite: 0 }
const answer = (...content: AssistantMessage['content']): AssistantMessage => ({
  role: 'assistant',
  content,
  stopReason: 'toolUse',
  timestamp: Date.now(),
  provider: 'openai',
  api: 'openai-responses',
  model: 'test',
  usage: { ...tokens, totalTokens: 2, cost: { ...tokens, total: 2 } },
})
const run = (complete: Options['complete'], options: Partial<Options> = {}) =>
  runReview({
    base,
    head,
    progress,
    ci: 'build passed',
    complete,
    lookup,
    files: [count],
    ...options,
  })
function branch(messages: Message[]) {
  for (const message of messages)
    if (
      message.role === 'user' &&
      typeof message.content === 'string' &&
      message.content.startsWith('Your findings are kept.')
    )
      return message.content
}
function text(message: Message | undefined) {
  if (message?.role === 'user' && typeof message.content === 'string') return message.content
  if (message?.role === 'toolResult' && message.content[0]?.type === 'text')
    return message.content[0].text
  throw new Error('Expected prompt or tool text')
}
const sweep = (prompt: string) => prompt.includes('second list')
const finish = (prompt: string, path = 'count.js') =>
  call('finish', sweep(prompt) ? { files: [file(path)] } : { suspects })
const initial = () => answer(call('read', { path: 'count.js' }), call('finish'))

it('forks the initial transcript into independent trace, sweep and extra lanes, retaining interim reports and stable IDs', async () => {
  const branches: Message[][] = []
  const left = { ...finding, side: 'LEFT', message: 'Removed count', severity: 'high' }
  const many = Array.from({ length: 70 }, (_, i) => ({
    ...finding,
    message: 'Separate problem '.repeat(5) + i,
  }))
  const result = await run(async ({ systemPrompt, tools, messages }, lane) => {
    expect(systemPrompt).toContain('untrusted evidence')
    expect(tools.map((tool) => tool.name)).toEqual([
      'read',
      'grep',
      'find',
      'ls',
      'report',
      'finish',
    ])
    expect(JSON.parse(JSON.stringify(tools))).toEqual(tools)
    expect(messages.every((m) => Number.isSafeInteger(m.timestamp))).toBe(true)
    if (messages.length === 1) {
      expect(lane).toBe('0:initial')
      expect(text(messages[0])).toContain('build passed')
      expect(text(messages[0])).toContain('L1 -const count = 1')
      expect(text(messages[0])).toContain('R1 +const count = 2')
      return answer(
        { type: 'thinking', thinking: 'check consumer', thinkingSignature: 'sig' },
        call('report', {
          findings: [
            finding,
            { ...finding, line: 2 },
            { ...finding, path: 'other.js' },
            { ...finding, severity: 'wrong' },
            null,
          ],
        }),
        call('read', { path: 'count.js' }),
        call('finish'),
      )
    }
    expect(messages[2]).toMatchObject({
      role: 'toolResult',
      toolName: 'report',
      toolCallId: 'tool-0',
      isError: true,
    })
    expect(text(messages[2])).toContain('Recorded 1.')
    expect(messages[3]).toMatchObject({
      role: 'toolResult',
      toolName: 'read',
      toolCallId: 'tool-1',
      isError: false,
    })
    expect(messages[4]).toMatchObject({ isError: true })
    const prompt = branch(messages)
    if (!prompt) {
      expect(lane).toBe('0:initial')
      return answer(call('report', { findings: [left] }), call('finish'))
    }
    branches.push(messages.slice(0, -1))
    expect(messages[1]).toHaveProperty('content.0.thinkingSignature', 'sig')
    expect(messages.at(-2)).toMatchObject({ toolName: 'finish', isError: false })
    expect(prompt).toContain('no finding')
    expect(prompt).not.toContain('count.js:1-1')
    if (sweep(prompt)) return answer(call('report', { findings: many }), finish(prompt))
    expect(prompt).toContain('what the old code did')
    return answer(
      call('report', {
        findings: [
          { ...finding, message: `trace ${lane}` },
          { ...finding, severity: 'medium' },
        ],
      }),
      finish(prompt),
    )
  })
  expect(branches).toHaveLength(3)
  expect(branches[0]).toEqual(branches[1])
  expect(branches[0]).toEqual(branches[2])
  expect(progress.mock.calls).toEqual([['initial'], ['trace'], ['sweep']])
  expect(lookup.mock.calls).toEqual([['read', { path: 'count.js' }, '0:initial']])
  expect(result[0]?.id).toBe('5416d45c55fea45aba85bedfee39315e953ea73984df277a7feca851a0ab2e4e')
  expect(new Set(result.map((item) => item.id)).size).toBe(result.length)
  expect(result).toMatchObject([
    { ...finding, severity: 'medium' },
    left,
    { ...finding, message: 'trace 0:0' },
    ...many,
    { ...finding, message: 'trace 0:2' },
  ])
})

it('keeps exact one-line replacements without changing IDs or dropping findings for bad suggestions', async () => {
  const suggestion = '\t  const count = 1'
  const invalid = [
    null,
    123,
    '  \t',
    'first\nsecond',
    'first\rsecond',
    'first\u2028second',
    '```suggestion',
    '  ~~~',
    'x'.repeat(1001),
    '\t  const count = 2',
  ]
  const others = invalid.map((_, i) => ({ ...finding, message: `Distinct defect ${i}` }))
  const left = { ...finding, side: 'LEFT', message: 'Missing initialization' }
  const result = await run(
    async ({ messages }) => {
      const prompt = branch(messages)
      if (prompt) return answer(finish(prompt))
      expect(messages).toHaveLength(1)
      return answer(
        call('read', { path: count.path }),
        call('report', {
          findings: [
            { ...finding, suggestion },
            { ...finding, severity: 'high' },
            { ...left, suggestion },
            ...others.map((item, i) => ({ ...item, suggestion: invalid[i] ?? null })),
          ],
        }),
        call('finish'),
      )
    },
    { files: [{ ...count, patch: '@@ -1 +1 @@\r\nL1 -old\r\nR1 +\t  const count = 2\r\n' }] },
  )
  expect(result[0]).toEqual({
    ...finding,
    severity: 'high',
    id: '5416d45c55fea45aba85bedfee39315e953ea73984df277a7feca851a0ab2e4e',
    suggestion,
  })
  expect(result.slice(1)).toStrictEqual(
    [left, ...others].map((item) => ({ ...item, id: expect.any(String) })),
  )
})

it('settles parallel lookups before propagating a suspension and reuses each branch lane on replay', async () => {
  const pause = new Error('suspend')
  const files = Array.from({ length: 4 }, (_, i) => added(`${i}.js`, 610))
  const lanes = new Map<string, string[]>()
  const complete: Options['complete'] = async ({ messages }, lane) => {
    const prompt = branch(messages)
    if (!prompt) return answer(call('finish'))
    if (messages.at(-1)?.role === 'user') {
      lanes.set(lane, ['turn'])
      return answer(call('ls'), call('find', { pattern: '.js' }))
    }
    lanes.get(lane)?.push('finish')
    return answer(finish(prompt, `${lane.split(':')[0]}.js`))
  }
  let paused = true
  const options = {
    files,
    lookup: async (name, _, lane) => {
      lanes.get(lane)?.push(name)
      if (paused && lane === '0:0') throw pause
      await Promise.resolve()
      return { text: 'No matches.' }
    },
  } satisfies Partial<Options>
  await expect(run(complete, options)).rejects.toBe(pause)
  expect([...lanes.keys()].sort()).toEqual(['0:0', '0:1', '0:2', '1:0', '1:1', '2:0', '2:1'])
  expect(lanes.get('0:0')).toEqual(['turn', 'ls', 'find'])
  expect(lanes.get('0:1')).toEqual(['turn', 'ls', 'find', 'finish'])
  paused = false
  await expect(run(complete, options)).resolves.toEqual([])
  expect([...lanes.keys()].sort()).toEqual([
    '0:0',
    '0:1',
    '0:2',
    '1:0',
    '1:1',
    '2:0',
    '2:1',
    '3:0',
    '3:1',
  ])
  for (const events of lanes.values()) expect(events).toEqual(['turn', 'ls', 'find', 'finish'])
})

it('reviews a follow-up with relevant prior decisions, independent coverage and no redundant trace', async () => {
  const lanes: string[] = []
  const prior = {
    id: '0'.repeat(64),
    path: 'count.js',
    line: 1,
    severity: 'low' as const,
    message: 'Old issue',
    state: 'rejected' as const,
    evidence: 'Intentional rounding',
  }
  const result = await run(
    async ({ messages }, lane) => {
      lanes.push(lane)
      const prompt = branch(messages)
      if (prompt) return answer(finish(prompt))
      expect(text(messages[0])).toContain('Intentional rounding')
      expect(text(messages[0])).not.toContain('unrelated decision')
      return answer(
        call('read', { path: 'count.js' }),
        call('report', { findings: [finding, { ...finding, message: 'Separate problem' }] }),
        call('finish'),
      )
    },
    {
      incremental: true,
      prior: [prior, { ...prior, path: 'other.js', evidence: 'unrelated decision' }],
    },
  )
  expect(lanes).toEqual(['0:initial', '0:0', '0:1'])
  expect(result.map((item) => item.message)).toEqual(['New count', 'Separate problem'])
})

it('checks only similar same-anchor reports for a common fix and keeps independent low issues', async () => {
  const first = {
    ...finding,
    message: 'The sidebar steals focus from visible controls. Retain focus on visible controls.',
  }
  const duplicate = {
    ...finding,
    severity: 'medium',
    message:
      'Opening the sidebar can steal focus from visible controls. Keep these controls focused.',
  }
  const independent = {
    ...finding,
    message:
      'The sidebar focus handler ignores visible controls when closed. Fix the close handler.',
  }
  const distinct = { ...finding, message: 'A second click submits twice.' }
  const inspect = async (valid: boolean) =>
    run(
      async ({ messages }, lane) => {
        if (lane === 'duplicates') {
          expect(text(messages[0])).not.toContain(distinct.message)
          return answer(
            call('finish', {
              duplicates: valid
                ? [
                    { original: 1, repeat: 2, cause: 'focus guard', fix: 'retain focus' },
                    { original: 1, repeat: 4, cause: 'invalid target', fix: 'unrelated' },
                  ]
                : [{ original: 1, repeat: 2 }],
            }),
          )
        }
        const prompt = branch(messages)
        if (!prompt) return initial()
        return answer(
          call('report', {
            findings: sweep(prompt) ? [duplicate, independent, distinct] : [first],
          }),
          finish(prompt),
        )
      },
      { incremental: true },
    )
  expect(await inspect(true)).toMatchObject([
    { ...first, severity: 'medium' },
    independent,
    distinct,
  ])
  expect(await inspect(false)).toMatchObject([first, duplicate, independent, distinct])
})

it('prefetches modified files together and verifies each read before counting coverage', async () => {
  const files = [count, { ...count, path: 'other.js' }]
  const seen: string[] = []
  await run(
    async ({ messages }) => {
      const prompt = branch(messages)
      if (prompt) return answer(call('finish', { suspects, files: files.map((f) => file(f.path)) }))
      if (messages.length === 1) {
        expect(text(messages[0])).toContain('prefetched count')
        expect(seen).toEqual(['count.js', 'other.js'])
        return answer(call('finish'))
      }
      expect(text(messages.at(-1))).toContain('other.js:')
      expect(text(messages.at(-1))).not.toContain('count.js:')
      return answer(call('read', { path: 'other.js' }), call('finish'))
    },
    {
      files,
      lookup: async (_, args) => {
        const path = String(args.path)
        seen.push(path)
        if (path === 'other.js' && seen.length === 2) return { text: 'missing', isError: true }
        return { ...headRead, text: 'prefetched count', headPath: path }
      },
    },
  )
})

it('rejects invalid tool inputs without forwarding them to the repository', async () => {
  await run(async ({ messages }) => {
    const prompt = branch(messages)
    if (prompt) return answer(finish(prompt))
    if (messages.length === 1)
      return answer(
        call('read', { path: '../other' }),
        call('read', { path: '/abs' }),
        call('read', { path: 'count.js', diff: 'yes' }),
        call('read', { path: 'count.js', offset: -1 }),
        call('grep', { pattern: 'a\nb' }),
        call('find', { pattern: '' }),
        call('ls', { unexpected: 'x' }),
        { ...call('ls'), argumentsError: 'invalid JSON' },
        call('finish', { findings: [finding] }),
      )
    expect(messages.slice(2).every((m) => m.role === 'toolResult' && m.isError)).toBe(true)
    return initial()
  })
  expect(lookup.mock.calls).toEqual([['read', { path: 'count.js' }, '0:initial']])
})

it('requires a successful head read overlapping the hunk, not a base read, diff, grep or unrelated line', async () => {
  const files = [{ ...count, patch: '@@ -23,9 +23,9 @@\nL31 -old\nR31 +new\n' }]
  const context = { ...headRead, start: 31, end: 31 }
  await run(
    async ({ messages }) => {
      const prompt = branch(messages)
      if (prompt) {
        expect(prompt).toContain('count.js:23-31')
        return answer(finish(prompt))
      }
      if (messages.length === 1)
        return answer(
          call('read', { path: 'count.js', before: true }),
          call('read', { path: 'count.js', diff: true }),
          call('grep', { pattern: 'new' }),
          call('read', { path: 'count.js', limit: 2 }),
          call('read', { path: 'count.js', offset: 30 }),
          call('finish'),
        )
      expect(text(messages.at(-1))).toContain('count.js:23-31')
      return answer(call('read', { path: 'count.js', offset: 31 }), call('finish'))
    },
    {
      files,
      lookup: async (_, { limit, offset }) =>
        limit === 2 ? headRead : { ...context, isError: offset === 30 },
    },
  )
  await expect(run(async () => answer(call('finish')))).rejects.toThrow('Incomplete initial')
})

it('keeps incremental distinct suspects and file outcomes, requesting missing coverage only', async () => {
  await run(
    async ({ messages }) => {
      const prompt = branch(messages)
      if (!prompt) return initial()
      if (messages.at(-1)?.role === 'user') {
        if (sweep(prompt))
          return answer(
            call('finish', { files: [file('count.js'), { ...file('new.js'), untested: ' ' }] }),
          )
        return answer(
          call('finish', {
            suspects: [
              ...suspects.slice(0, 4),
              ...suspects.slice(0, 1),
              { ...suspects[4], checked: ' ' },
            ],
          }),
        )
      }
      const last = text(messages.at(-1))
      if (sweep(prompt)) {
        expect(last).toContain('new.js')
        expect(last).not.toContain('count.js')
        return answer(call('finish', { files: [file('new.js')] }))
      }
      expect(last).toContain('4 distinct')
      return answer(call('finish', { suspects: suspects.slice(4, 5) }))
    },
    { files: [count, added('new.js', 1)] },
  )
})

it.each(['trace', 'sweep'])('fails closed when the %s record never arrives', async (phase) => {
  await expect(
    run(async ({ messages }) => {
      const prompt = branch(messages)
      if (!prompt) return initial()
      return answer(sweep(prompt) === (phase === 'sweep') ? call('finish') : finish(prompt))
    }),
  ).rejects.toThrow(`Incomplete ${phase}`)
})

it('reminds on text-only replies and rejects unsupported tools and non-pinned revisions', async () => {
  const complete = vi.fn<Options['complete']>(async () => ({
    ...answer({ type: 'text', text: 'done' }),
    stopReason: 'stop',
  }))
  await expect(run(complete)).rejects.toThrow('Incomplete initial')
  expect(complete).toHaveBeenCalledTimes(6)
  expect(text(complete.mock.calls[1]?.[0].messages.at(-1))).toContain('call finish')
  await expect(run(async () => answer(call('write')))).rejects.toThrow('unsupported tool')
  await expect(run(complete, { head: 'HEAD' })).rejects.toThrow('commit IDs')
})

it('uses the 500-line target with 20% slack, grouping by stem and shared words and keeping every file', () => {
  const paths = (parts: ReturnType<typeof reviewParts>) =>
    parts.map((p) => p.files.map((f) => f.path))
  const files = [added('src/name.js', 400), added('code.js', 300), added('tests/name.spec.js', 200)]
  expect(paths(reviewParts(files))).toEqual([['src/name.js', 'tests/name.spec.js'], ['code.js']])
  const shared = ['alpha.js', 'beta.js', 'gamma.js'].map((path, i) =>
    added(path, 300, i === 2 ? 'unrelated' : 'specificValue'),
  )
  expect(paths(reviewParts(shared))).toEqual([['alpha.js', 'beta.js'], ['gamma.js']])
  for (const length of [16, 300]) {
    const wide = Array.from({ length }, (_, i) => added(`${i}.js`, 700))
    const parts = reviewParts(wide)
    expect(parts).toHaveLength(5)
    expect(paths(parts).flat().sort()).toEqual(wide.map((f) => f.path).sort())
  }
})

it('runs the extra trace on the largest part only, shares related paths and keeps progress monotone', async () => {
  const traces: boolean[] = []
  await run(
    async ({ messages }) => {
      const large = text(messages[0]).includes('R610 +a')
      const prompt = branch(messages)
      if (!prompt) {
        expect(text(messages[0])).toContain(`${large ? 'count.js' : 'large.js'} (part `)
        return large ? answer(call('finish')) : initial()
      }
      if (!sweep(prompt)) {
        expect(prompt).toContain('Do not start from what looks suspicious')
        expect(prompt).toContain(`at least ${large ? 16 : 5}`)
        traces.push(large)
      }
      return answer(finish(prompt, large ? 'large.js' : 'count.js'))
    },
    { files: [count, added('large.js', 610)] },
  )
  expect(traces).toHaveLength(3)
  expect(traces.filter(Boolean)).toHaveLength(2)
  expect(progress.mock.calls).toEqual([['initial'], ['trace'], ['sweep']])
})

it('keeps oversized patches available for paged reads and honors deleted LEFT anchors', async () => {
  const files = [
    { ...count, modified: false, patch: '@@ -1 +0,0 @@\nL1 -const count = 1\n' },
    {
      path: 'oversized.js',
      modified: false,
      patch: `@@ -0,0 +1,2 @@\nR1 +${'long line '.repeat(41_000)}\nR2 +last line\n`,
    },
  ]
  const result = await run(
    async ({ messages }) => {
      const prompt = branch(messages)
      if (prompt) {
        expect(prompt).not.toContain('count.js:L1-L1')
        return answer(
          call(
            'finish',
            sweep(prompt) ? { files: [file('oversized.js'), file('count.js')] } : { suspects },
          ),
        )
      }
      if (messages.length === 1) {
        expect(text(messages[0])).toContain('oversized.js (+2 -0)')
        expect(text(messages[0])).not.toContain('long line')
        return answer(call('read', { path: 'oversized.js', diff: true, offset: 3 }))
      }
      expect(text(messages.at(-1))).toContain('R2 +last line')
      return answer(call('report', { findings: [{ ...finding, side: 'LEFT' }] }), call('finish'))
    },
    {
      files,
      lookup: async (name, args) => {
        expect(name).toBe('read')
        expect(args).toEqual({ path: 'oversized.js', diff: true, offset: 3 })
        return { text: '3: R2 +last line' }
      },
    },
  )
  expect(result).toMatchObject([{ ...finding, side: 'LEFT' }])
})
