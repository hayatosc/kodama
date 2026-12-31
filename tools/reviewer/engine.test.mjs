import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vite-plus/test'
import { reviewParts } from './engine-diff.mjs'
import { runReview } from './engine.mjs'
import { report } from './review.mjs'

const git = (...args) => execFileSync('git', args, { encoding: 'utf8' }).trim()
let dir, base, head, progress, id
function commit(files) {
  for (const [path, value] of Object.entries(files)) writeFileSync(join(dir, path), value)
  git('add', '-A')
  git('-c', 'user.name=Fixture', '-c', 'user.email=test@example.org', 'commit', '-qm', 'fixture')
  return git('rev-parse', 'HEAD')
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'engine-test-'))
  git('init', '-q', dir)
  vi.stubEnv('GIT_DIR', join(dir, '.git'))
  vi.stubEnv('GIT_WORK_TREE', dir)
  symlinkSync(join(dir, 'runner.txt'), join(dir, 'link'))
  base = commit({ 'count.js': 'const count = 1\n', 'other.js': 'unchanged\n' })
  head = commit({ 'count.js': 'const count = 2\n' })
  progress = vi.fn(async () => {})
  id = 0
})
afterEach(() => {
  vi.unstubAllEnvs()
  rmSync(dir, { recursive: true, force: true })
})

const finding = { path: 'count.js', line: 1, side: 'RIGHT', severity: 'low', message: 'New count' }
const file = (file) => ({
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
const call = (name, args = {}) => ({ type: 'toolCall', id: `tool-${id++}`, name, arguments: args })
const answer = (...content) => ({
  role: 'assistant',
  content,
  stopReason: 'toolUse',
  timestamp: Date.now(),
})
const run = (complete) => runReview({ base, head, progress, ci: 'build passed', complete })
const branch = (messages) =>
  messages.find((m) => m.role === 'user' && m.content.startsWith('Your findings are kept.'))
    ?.content
const sweep = (prompt) => prompt.includes('second list')
const finish = (prompt, path = 'count.js') =>
  call('finish', sweep(prompt) ? { files: [file(path)] } : { suspects })
const initial = () => answer(call('read', { path: 'count.js' }), call('finish'))

it('copies the entire initial Pi transcript into independent trace, sweep and extra sessions, retaining interim findings and stable IDs', async () => {
  const branches = []
  let traces = 0
  const left = { ...finding, side: 'LEFT', message: 'Removed count', severity: 'high' }
  const many = Array.from({ length: 70 }, (_, i) => ({
    ...finding,
    message: 'Separate problem '.repeat(5) + i,
  }))
  const result = await run(async ({ systemPrompt, tools, messages }) => {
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
      expect(messages[0].content).toContain('build passed')
      expect(messages[0].content).toContain('L1 -const count = 1')
      expect(messages[0].content).toContain('R1 +const count = 2')
      return answer(
        { type: 'thinking', thinking: 'check consumer', thinkingSignature: 'sig' },
        call('report', {
          findings: [
            finding,
            { ...finding, line: 2 },
            { ...finding, path: 'other.js' },
            { ...finding, severity: 'wrong' },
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
    expect(messages[2].content[0].text).toContain('Recorded 1.')
    expect(messages[3]).toMatchObject({
      role: 'toolResult',
      toolName: 'read',
      toolCallId: 'tool-1',
      isError: false,
    })
    expect(messages[4].isError).toBe(true)
    const prompt = branch(messages)
    if (!prompt) return answer(call('report', { findings: [left] }), call('finish'))
    branches.push(messages.slice(0, -1))
    expect(messages[1].content[0].thinkingSignature).toBe('sig')
    expect(messages.at(-2)).toMatchObject({ toolName: 'finish', isError: false })
    expect(prompt).toContain('no finding')
    expect(prompt).not.toContain('count.js:1-1')
    if (sweep(prompt)) return answer(call('report', { findings: many }), finish(prompt))
    expect(prompt).toContain('what the old code did')
    return answer(
      call('report', { findings: [{ ...finding, message: `trace ${++traces}` }, finding] }),
      finish(prompt),
    )
  })
  expect(branches).toHaveLength(3)
  expect(branches[0]).toEqual(branches[1])
  expect(branches[0]).toEqual(branches[2])
  expect(progress.mock.calls).toEqual([['initial'], ['trace'], ['sweep']])
  expect(result).toEqual(
    report(base, head, [
      finding,
      left,
      { ...finding, message: 'trace 1' },
      ...many,
      { ...finding, message: 'trace 2' },
    ]),
  )
})

it('only reads regular tracked blobs at pinned revisions, searches literally and never follows working-tree symlinks', async () => {
  commit({ 'count.js': 'newer commit\n' })
  writeFileSync(join(dir, 'runner.txt'), 'runner-only data')
  rmSync(join(dir, 'count.js'))
  symlinkSync('runner.txt', join(dir, 'count.js'))
  const result = await run(async ({ messages }) => {
    const prompt = branch(messages)
    if (prompt) return answer(finish(prompt))
    if (messages.length === 1)
      return answer(
        call('read', { path: './count.js' }),
        call('read', { path: 'count.js', before: true }),
        call('grep', { pattern: 'const count' }),
        call('grep', { pattern: 'const count', before: true }),
        call('grep', { pattern: '.*' }),
        call('grep', { pattern: 'runner-only' }),
        call('ls'),
        call('find', { pattern: '.js' }),
        call('read', { path: 'count.js', diff: true }),
        ...[
          'link',
          'runner.txt',
          '../runner.txt',
          join(dir, 'runner.txt'),
          '.git/config',
          ':count.js',
        ].map((path) => call('read', { path })),
      )
    const results = messages.slice(2).map((m) => m.content[0].text)
    expect(results.slice(0, 8)).toEqual([
      '1: const count = 2\n',
      '1: const count = 1\n',
      'count.js:1:const count = 2\n',
      'count.js:1:const count = 1\n',
      'No matches.',
      'No matches.',
      'count.js\nother.js',
      'count.js\nother.js',
    ])
    expect(results[8]).toContain('L1 -const count = 1')
    expect(messages.slice(11).every((m) => m.isError)).toBe(true)
    expect(results.join('')).not.toMatch(/newer commit|runner-only/)
    return answer(call('finish'))
  })
  expect(result.findings).toEqual([])
})

it('requires a successful head read overlapping the actual hunk, not a base read, diff, grep or unrelated line', async () => {
  base = commit({ 'count.js': 'same\n'.repeat(30) + 'old\n' })
  head = commit({ 'count.js': 'same\n'.repeat(30) + 'new\n' })
  await run(async ({ messages }) => {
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
        call('finish'),
      )
    expect(messages.at(-1).content[0].text).toContain('count.js:23-31')
    return answer(call('read', { path: 'count.js', offset: 31 }), call('finish'))
  })
  await expect(run(async () => answer(call('finish')))).rejects.toThrow('Incomplete initial')
})

it('keeps incremental distinct suspects and file outcomes, requesting missing coverage only', async () => {
  head = commit({ 'new.js': 'new\n' })
  await run(async ({ messages }) => {
    const prompt = branch(messages)
    if (!prompt) return initial()
    if (messages.at(-1).role === 'user') {
      if (sweep(prompt))
        return answer(
          call('finish', { files: [file('count.js'), { ...file('new.js'), untested: ' ' }] }),
        )
      return answer(
        call('finish', {
          suspects: [...suspects.slice(0, 4), suspects[0], { ...suspects[4], checked: ' ' }],
        }),
      )
    }
    const last = messages.at(-1).content[0].text
    if (sweep(prompt)) {
      expect(last).toContain('new.js')
      expect(last).not.toContain('count.js')
      return answer(call('finish', { files: [file('new.js')] }))
    }
    expect(last).toContain('4 distinct')
    return answer(call('finish', { suspects: [suspects[4]] }))
  })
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
  const complete = vi.fn(async () => ({
    ...answer({ type: 'text', text: 'done' }),
    stopReason: 'stop',
  }))
  await expect(run(complete)).rejects.toThrow('Incomplete initial')
  expect(complete).toHaveBeenCalledTimes(6)
  expect(complete.mock.calls[1][0].messages.at(-1).content).toContain('call finish')
  await expect(run(async () => answer(call('write')))).rejects.toThrow('unsupported tool')
  head = 'HEAD'
  await expect(run(complete)).rejects.toThrow('commit IDs')
})

it('uses the 500-line target with 20% slack, grouping related files by stem and shared words and keeping every file', () => {
  const files = ['src/name.js', 'code.js', 'tests/name.spec.js'].map((path, i) => ({
    path,
    size: [400, 300, 200][i],
    patch: 'R1 +common',
  }))
  const paths = (parts) => parts.map((p) => p.files.map((f) => f.path))
  expect(paths(reviewParts(files))).toEqual([['src/name.js', 'tests/name.spec.js'], ['code.js']])
  const shared = ['alpha.js', 'beta.js', 'gamma.js'].map((path, i) => ({
    path,
    size: 300,
    patch: i === 2 ? 'R1 +unrelated' : 'R1 +specificValue',
  }))
  expect(paths(reviewParts(shared))).toEqual([['alpha.js', 'beta.js'], ['gamma.js']])
  for (const length of [16, 300]) {
    const wide = Array.from({ length }, (_, i) => ({ path: `${i}.js`, size: 700, patch: '' }))
    const parts = reviewParts(wide)
    expect(parts).toHaveLength(5)
    expect(paths(parts).flat().sort()).toEqual(wide.map((f) => f.path).sort())
  }
})

it('runs the extra trace only on the largest part, shares related paths and keeps progress monotone', async () => {
  head = commit({ 'large.js': 'a\n'.repeat(610) })
  const traces = []
  await run(async ({ messages }) => {
    const large = messages[0].content.includes('R610 +a')
    const prompt = branch(messages)
    if (!prompt) {
      expect(messages[0].content).toContain(`${large ? 'count.js' : 'large.js'} (part `)
      return large ? answer(call('finish')) : initial()
    }
    if (!sweep(prompt)) {
      expect(prompt).toContain('Do not start from what looks suspicious')
      expect(prompt).toContain(`at least ${large ? 16 : 5}`)
      traces.push(large)
    }
    return answer(finish(prompt, large ? 'large.js' : 'count.js'))
  })
  expect(traces).toHaveLength(3)
  expect(traces.filter(Boolean)).toHaveLength(2)
  expect(progress.mock.calls).toEqual([['initial'], ['trace'], ['sweep']])
})

it('keeps oversized patches available for paged reads and honors deleted LEFT anchors', async () => {
  rmSync(join(dir, 'count.js'))
  head = commit({ 'oversized.js': 'long line '.repeat(41_000) + '\nlast line\n' })
  const result = await run(async ({ messages }) => {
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
      expect(messages[0].content).toContain('oversized.js (+2 -0)')
      expect(messages[0].content).not.toContain('long line')
      return answer(call('read', { path: 'oversized.js', diff: true, offset: 8 }))
    }
    expect(messages.at(-1).content[0].text).toContain('R2 +last line')
    return answer(call('report', { findings: [{ ...finding, side: 'LEFT' }] }), call('finish'))
  })
  expect(result.findings).toMatchObject([{ ...finding, side: 'LEFT' }])
})
