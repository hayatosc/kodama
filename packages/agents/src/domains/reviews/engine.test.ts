import type { AssistantMessage, Message, ToolCall } from '@earendil-works/pi-ai'
import { beforeEach, expect, it, vi } from 'vite-plus/test'
import type { ReviewLookup, ReviewPatch } from '../../protocol.ts'
import { reviewParts } from './diff.ts'
import { initialPrompt } from './prompts.ts'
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
      if (paused && lane === '0:0') {
        if (name === 'ls') throw pause
        await new Promise((resolve) => setTimeout(resolve, 0))
        lanes.get(lane)?.push('settled')
      }
      await Promise.resolve()
      return { text: 'No matches.' }
    },
  } satisfies Partial<Options>
  await expect(run(complete, options)).rejects.toBe(pause)
  expect([...lanes.keys()].sort()).toEqual(['0:0', '0:1', '0:2', '1:0', '1:1', '2:0', '2:1'])
  expect(lanes.get('0:0')).toEqual(['turn', 'ls', 'find', 'settled'])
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
  const patch = `Latest edits: R1\ndiff --git a/count.js b/count.js\nindex abc..def 100644\n--- a/count.js\n+++ b/count.js\n${count.patch}`
  const prior = {
    id: '0'.repeat(64),
    path: 'count.js',
    line: 1,
    severity: 'low' as const,
    message: 'Old issue '.repeat(22) + 'when rounding',
    state: 'rejected' as const,
    evidence: 'Details '.repeat(24) + 'Intentional rounding',
  }
  const result = await run(
    async ({ messages }, lane) => {
      lanes.push(lane)
      const prompt = branch(messages)
      if (prompt) return answer(finish(prompt))
      const content = text(messages[0])
      expect(content).toContain(`=== count.js\nLatest edits: R1\n${count.patch}`)
      expect(content).not.toContain('diff --git')
      for (const side of ['LEFT', 'RIGHT', null])
        expect(content).toContain(
          JSON.stringify([prior.path, side, 1, prior.state, prior.message, prior.evidence]),
        )
      expect(content).not.toContain('unrelated decision')
      expect(content).toContain('older evidence文')
      const rows = content.split('\n').filter((line) => line.startsWith('["count.js"'))
      expect(new TextEncoder().encode(rows.join('\n')).byteLength).toBeLessThanOrEqual(12_000)
      expect(content).not.toContain('Already opened at head')
      expect(content).toContain('use read at the changed head lines of every modified file')
      return answer(
        call('read', { path: 'count.js' }),
        call('report', { findings: [finding, { ...finding, message: 'Separate problem' }] }),
        call('finish'),
      )
    },
    {
      incremental: true,
      files: [{ ...count, patch }],
      prior: [
        { ...prior, evidence: 'older evidence' + '文'.repeat(3700) },
        { ...prior, path: 'other.js', evidence: 'unrelated decision' },
        prior,
        { ...prior, side: 'LEFT' },
        { ...prior, side: 'RIGHT' },
      ],
    },
  )
  expect(lanes).toEqual(['0:initial', '0:0', '0:1'])
  expect(result.map((item) => item.message)).toEqual(['New count', 'Separate problem'])
})

it('skips a prior anchor too large for the remaining bytes without losing a smaller decision', () => {
  const path = 'long/'.repeat(100) + 'file.js'
  const parts = reviewParts([count, { ...count, path }])
  const part = parts[0]
  if (!part) throw new Error('Missing review part')
  const prior = {
    ...finding,
    id: '0'.repeat(64),
    side: 'RIGHT',
    severity: 'low',
    state: 'open',
  } as const
  const prompt = initialPrompt(
    parts,
    part,
    '',
    [
      { ...prior, message: 'short older decision' },
      { ...prior, path, message: 'unfittable decision' },
      { ...prior, message: 'x'.repeat(11700) },
    ],
    true,
  )
  expect(prompt).toContain('short older decision')
  expect(prompt).not.toContain('unfittable decision')
  expect(prompt).toContain('x'.repeat(11700))
})

it('retains an oversized newest rejection and its shorter response as valid JSON', async () => {
  const prior = {
    ...finding,
    id: '0'.repeat(64),
    side: 'RIGHT' as const,
    severity: 'low' as const,
    state: 'rejected' as const,
    message: 'Rejected issue ' + '📝"\n'.repeat(3000),
    evidence: 'Intentional rounding' + 'x'.repeat(9000),
  }
  await run(
    async ({ messages }) => {
      const prompt = branch(messages)
      if (prompt) return answer(finish(prompt))
      const row = text(messages[0])
        .split('\n')
        .find((line) => line.startsWith('["count.js"'))
      expect(new TextEncoder().encode(row).byteLength).toBeLessThanOrEqual(12_000)
      expect(JSON.parse(row ?? 'null')).toEqual([
        prior.path,
        prior.side,
        prior.line,
        prior.state,
        expect.stringMatching(/^Rejected issue 📝"\n.*…$/su),
        prior.evidence,
      ])
      return initial()
    },
    { prior: [{ ...prior, message: 'Older issue' }, prior] },
  )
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
      'Opening the sidebar steals focus from visible controls. Retain focus when opening it.',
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
          expect(text(messages[0])).toContain(independent.message)
          expect(text(messages[0])).not.toContain(distinct.message)
          return answer(
            call('finish', {
              duplicates: valid
                ? [
                    { original: 1, repeat: 2, cause: 'steals focus', fix: 'Retain focus' },
                    { original: 1, repeat: 3, cause: 'visible controls', fix: 'Retain focus' },
                    { original: 1, repeat: 3, cause: 'steals focus', fix: 'visible controls' },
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
  const files = [
    { ...count, patch: '@@ -1 +0,0 @@\nL1 -deleted\n@@ -23 +500 @@\nL23 -old\nR500 +new\n' },
    { ...count, path: 'other.js' },
  ]
  const seen: ReviewLookup['args'][] = []
  await run(
    async ({ messages }) => {
      const prompt = branch(messages)
      if (prompt) return answer(call('finish', { suspects, files: files.map((f) => file(f.path)) }))
      if (messages.length === 1) {
        expect(text(messages[0])).toContain('prefetched count')
        expect(seen).toEqual([
          { path: 'count.js', offset: 488, limit: 48 },
          { path: 'other.js', offset: 1, limit: 48 },
        ])
        return answer(call('finish'))
      }
      expect(text(messages.at(-1))).toContain('other.js:')
      expect(text(messages.at(-1))).not.toContain('count.js:')
      return answer(call('read', { path: 'other.js' }), call('finish'))
    },
    {
      files,
      lookup: async (_, args) => {
        seen.push(args)
        if (seen.length === 2) return { text: 'missing', isError: true }
        const start = Number(args.offset ?? 1)
        const end = start + Number(args.limit ?? 1) - 1
        return { text: 'prefetched count', headPath: String(args.path), start, end }
      },
    },
  )
  expect(seen[2]).toEqual({ path: 'other.js' })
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
  const files = [
    { ...count, patch: '@@ -1 +0,0 @@\nL1 -deleted\n@@ -23,9 +23,9 @@\nL31 -old\nR31 +new\n' },
  ]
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
    if (length === 16) expect(parts).toHaveLength(5)
    else expect(parts.every((part) => part.files.length <= 40)).toBe(true)
    expect(paths(parts).flat().sort()).toEqual(wide.map((f) => f.path).sort())
  }
})

it('batches very wide reviews by patch volume and requires coverage in each batch', async () => {
  const files = Array.from({ length: 201 }, (_, i) => added(`${i}.js`, 1, 'a'.repeat(10000)))
  const parts = reviewParts(files)
  expect(parts.flatMap((p) => p.files.map((f) => f.path))).toEqual(files.map((f) => f.path))
  const seen = new Set<string>()
  await run(
    async ({ messages }, lane) => {
      const part = parts[Number(lane.split(':')[0])]
      if (!part) throw new Error('Unknown batch')
      expect(part.files.reduce((n, f) => n + f.patch.length, 0)).toBeLessThanOrEqual(240_000)
      expect(part.files.every((f) => f.shown)).toBe(true)
      if (messages.length === 1) return answer(call('finish'))
      expect(text(messages.at(-1))).toContain('no complete entry')
      const records = part.files.map(({ path }) => {
        expect(seen.has(path)).toBe(false)
        seen.add(path)
        return file(path)
      })
      return answer(call('finish', { files: records }))
    },
    { files },
  )
  expect(seen.size).toBe(files.length)
})

it('requires changed-line reads for modified logic and records for documents in incremental batches', async () => {
  const doc = added('manual.md', 1, 'a'.repeat(300_000))
  const files = [count, doc, ...Array.from({ length: 199 }, (_, i) => added(`${i}.js`, 1))]
  const parts = reviewParts(files)
  const calls = new Set<string>()
  await run(
    async ({ messages }, lane) => {
      const part = parts[Number(lane.split(':')[0])]
      if (!part) throw new Error('Unknown batch')
      const prompt = text(messages[0])
      expect(prompt).toContain('Check the delta first')
      const path = part.files[0]?.path
      if (path === count.path) {
        if (messages.length === 1) return answer(call('finish', { files: [file(count.path)] }))
        expect(text(messages.at(-1))).toContain('not opened')
        if (messages.length < 11) return answer(call('finish'))
        calls.add(path)
        return answer(call('read', { path }), call('finish'))
      }
      if (path === doc.path) {
        expect(prompt).toContain('manual.md (+1 -0)')
        expect(prompt).not.toContain(doc.patch)
        if (messages.length === 1) return answer(call('finish'))
        expect(text(messages.at(-1))).toContain(doc.path)
        calls.add(path)
      }
      return answer(call('finish', { files: part.files.map((f) => file(f.path)) }))
    },
    {
      files,
      incremental: true,
      lookup: async (_, args) => (args.offset ? { text: '', isError: true } : headRead),
    },
  )
  expect(calls).toEqual(new Set([count.path, doc.path]))
})

it('checks pure moves and accepts only real changed lines on the renamed path', async () => {
  const move = 'rename from old/a file.js\nrename to new/a file.js\n'
  const rename = 'rename from old/count.js\nrename to count.js\n'
  const left = { ...finding, side: 'LEFT' }
  let checkedMove = false
  const result = await run(
    async ({ messages }) => {
      const prompt = branch(messages)
      if (prompt && sweep(prompt) && messages.at(-1)?.role === 'toolResult') {
        expect(text(messages.at(-1))).toContain('new/a file.js')
        checkedMove = true
        return answer(finish(prompt, 'new/a file.js'))
      }
      if (prompt) return answer(finish(prompt))
      if (messages.length === 1) {
        const content = text(messages[0])
        expect(content).toContain(move)
        expect(content).toContain(rename + count.patch)
        expect(content).toContain('relative imports')
        expect(content).toContain('rename from path for before=true')
        expect(content).toContain('A pure move has no line anchor')
        expect(content).toContain('Validated before the rename')
        return answer(
          call('read', { path: count.path }),
          call('read', { path: 'old/count.js', before: true, diff: true, offset: 4, limit: 1 }),
          call('read', { path: 'new/a file.js', diff: true }),
          call('report', {
            findings: [
              left,
              { ...left, path: 'old/count.js' },
              { ...finding, path: 'new/a file.js' },
            ],
          }),
          call('finish'),
        )
      }
      expect(text(messages[3])).toBe('4: L1 -const count = 1\n[More lines: use offset 5]')
      expect(text(messages[4])).toBe('1: rename from old/a file.js\n2: rename to new/a file.js\n')
      expect(text(messages[5])).toContain('Recorded 1. Not recorded (1-based): 2, 3.')
      return answer(call('finish'))
    },
    {
      prior: [
        {
          ...finding,
          id: 'old',
          path: 'old/count.js',
          side: 'LEFT',
          severity: 'low',
          state: 'rejected',
          evidence: 'Validated before the rename',
        },
      ],
      files: [
        { path: 'new/a file.js', patch: move, modified: false },
        { ...count, patch: rename + count.patch },
      ],
    },
  )
  expect(result).toMatchObject([left])
  expect(checkedMove).toBe(true)
})

it('balances wide low-line-count reviews without repeating long lists of other parts', () => {
  const files = Array.from({ length: 120 }, (_, i) => added(`${i}.js`, 1))
  const parts = reviewParts(files)
  expect(parts.map((part) => part.files.length)).toEqual([40, 40, 40])
  expect(parts.flatMap((part) => part.files.map((f) => f.path)).sort()).toEqual(
    files.map((f) => f.path).sort(),
  )
  for (const part of parts) {
    const prompt = initialPrompt(parts, part, '')
    expect(prompt).toContain('and 40 more')
    expect(prompt).toContain('.js (part ')
  }
})

it('isolates a late oversized hunk and keeps every move visible alongside an edit', () => {
  const moves = Array.from({ length: 160 }, (_, i) => ({
    path: `new/${i}.svg`,
    patch: `rename from old/${i}.svg\nrename to new/${i}.svg\n`,
    modified: false,
  }))
  expect(
    reviewParts([added('a.js', 300), added('a.test.js', 190), ...moves.slice(0, 1)]),
  ).toHaveLength(1)
  const heavy = added('large.js', 3000, 'a'.repeat(140))
  const parts = reviewParts([...moves, count, heavy])
  expect(parts.map((part) => part.size)).toEqual([2, 3000])
  expect(parts[1]?.files).toMatchObject([heavy])
  const first = parts[0]
  if (!first) throw new Error('Missing review part')
  const prompt = initialPrompt(parts, first, '')
  for (const move of moves) expect(prompt).toContain(move.patch)
  expect(prompt).not.toContain('(+0 -0)')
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
