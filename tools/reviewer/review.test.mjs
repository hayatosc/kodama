import { execFileSync } from 'node:child_process'
import { readFileSync, writeFileSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vite-plus/test'
import { check } from './check.mjs'
import { partition, report, review } from './review.mjs'

const git = (...args) => execFileSync('git', args, { encoding: 'utf8' }).trim()
let dir
function snapshot(text) {
  writeFileSync(join(dir, 'count.js'), text)
  git('add', 'count.js')
  git('-c', 'user.name=Fixture', '-c', 'user.email=test@example.org', 'commit', '-qm', 'fixture')
  return git('rev-parse', 'HEAD')
}
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'review-test-'))
  git('init', '-q', dir)
  vi.stubEnv('GIT_DIR', join(dir, '.git'))
  vi.stubEnv('GIT_WORK_TREE', dir)
  snapshot('const n = 1\n')
  snapshot('const n = 2\n')
})
afterEach(() => {
  vi.unstubAllEnvs()
  rmSync(dir, { recursive: true, force: true })
})
const finding = {
  path: 'count.js',
  line: 1,
  side: 'RIGHT',
  severity: 'low',
  message: 'Count changed',
}

it('forks the same initial session and delivers every distinct finding, including low severity and deletions', async () => {
  const calls = []
  const result = await review('HEAD~1', 'fixture', async (_, dir, path, prompt) => {
    calls.push(path)
    if (prompt.startsWith('Review this')) {
      expect(prompt).toContain('L1 -const n = 1')
      expect(prompt).toContain('R1 +const n = 2')
      writeFileSync(path, 'first')
      return JSON.stringify({
        requests: [{ path: 'count.js', line: 1, before: true }, { search: 'const n' }],
      })
    }
    expect(readFileSync(path, 'utf8')).toBe('first')
    if (prompt.startsWith('Lookup')) {
      expect(prompt).toContain('const n = 1')
      expect(prompt).toContain('const n = 2')
      return JSON.stringify({ findings: [finding], checks: [] })
    }
    expect(prompt).toContain('count.js:L1')
    expect(prompt).not.toContain('count.js:R1')
    writeFileSync(path, 'fork')
    const sweep = path.endsWith('-sweep.jsonl')
    return JSON.stringify({
      findings: [sweep ? { ...finding, side: 'LEFT' } : finding],
      checks: sweep ? [{ path: 'count.js', outcome: 'reported' }] : ['a', 'b', 'c', 'd', 'e'],
    })
  })
  expect(new Set(calls).size).toBe(4)
  expect(result.findings).toHaveLength(2)
  expect(result.github.commit_id).toBe(result.head)
  expect(result.github.comments.map((x) => x.side)).toEqual(['RIGHT', 'LEFT'])
  for (const [index, item] of result.findings.entries())
    expect(result.github.comments[index].body).toContain(item.id)
})

it('keeps intermediate reports through more lookups and a corrected final answer', async () => {
  let corrections = 0
  const result = await review('HEAD~1', 'fixture', async (_, dir, path, prompt) => {
    writeFileSync(path, 'session')
    if (prompt.startsWith('Review this')) {
      return JSON.stringify({ findings: [finding], requests: [{ search: 'const n' }] })
    }
    if (prompt.startsWith('Lookup')) {
      expect(prompt).toContain('Saved 1 findings')
      return JSON.stringify({ findings: [{ ...finding, line: 99 }], checks: [] })
    }
    if (prompt.startsWith('Invalid answer')) {
      corrections++
      return JSON.stringify({ findings: [{ ...finding, message: 'Second issue' }], checks: [] })
    }
    return JSON.stringify({
      findings: [],
      checks: path.endsWith('sweep.jsonl')
        ? [{ path: 'count.js', outcome: 'reported' }]
        : ['a', 'b', 'c', 'd', 'e'],
    })
  })
  expect(corrections).toBe(1)
  expect(result.findings.map((x) => x.message)).toEqual(['Count changed', 'Second issue'])
})

it('fails instead of publishing an incomplete review', async () => {
  await expect(
    review('HEAD~1', 'fixture', async (_, directory, path, prompt) =>
      prompt.startsWith('Review this')
        ? JSON.stringify({ requests: [{ path: 'count.js', line: 1 }] })
        : JSON.stringify({ findings: [{ ...finding, line: 99 }], checks: [] }),
    ),
  ).rejects.toThrow('Incomplete')
  await expect(
    review('HEAD~1', 'fixture', async (_, dir, path, prompt) => {
      writeFileSync(path, 'test')
      if (prompt.startsWith('Review this'))
        return JSON.stringify({ requests: [{ search: 'const n' }] })
      return JSON.stringify({ findings: [], checks: [] })
    }),
  ).rejects.toThrow('Incomplete trace')
})

it('rejects a clean result without a successful lookup', async () => {
  await expect(
    review('HEAD~1', 'fixture', async (_, dir, path, prompt) => {
      writeFileSync(path, 'test')
      if (prompt.startsWith('Review this'))
        return JSON.stringify({ requests: [{ search: 'absentName' }] })
      return JSON.stringify({ findings: [], checks: [] })
    }),
  ).rejects.toThrow('Incomplete initial')
})

it('retains findings and file outcomes when the sweep finishes across turns', async () => {
  writeFileSync(join(dir, 'other.js'), 'export const other = 1\n')
  git('add', 'other.js')
  snapshot('const n = 3\n')
  let continued = false
  const r = await review('HEAD~1', 'fixture', async (_, directory, path, prompt) => {
    writeFileSync(path, 'test')
    if (prompt.startsWith('Review this'))
      return JSON.stringify({ requests: [{ path: 'count.js', line: 1 }] })
    if (!path.endsWith('sweep.jsonl'))
      return JSON.stringify({ findings: [], checks: ['a', 'b', 'c', 'd', 'e'] })
    if (prompt.startsWith('Continue this'))
      return JSON.stringify({
        findings: [finding],
        checks: [{ path: 'count.js', outcome: 'reported' }],
      })
    expect(prompt).toContain('other.js')
    expect(prompt).not.toContain('count.js')
    continued = true
    return JSON.stringify({
      findings: [],
      checks: [{ path: 'other.js', outcome: 'export verified at line 1' }],
    })
  })
  expect(continued).toBe(true)
  expect(r.findings).toMatchObject([finding])
})

it('requires an outcome for each file, not just copied file names', async () => {
  await expect(
    review('HEAD~1', 'fixture', async (_, dir, path, prompt) => {
      writeFileSync(path, 'session')
      if (prompt.startsWith('Review this'))
        return JSON.stringify({ requests: [{ search: 'const n' }] })
      return JSON.stringify({
        findings: [],
        checks: path.endsWith('sweep.jsonl')
          ? [{ path: 'count.js', outcome: ' ' }]
          : ['a', 'b', 'c', 'd', 'e'],
      })
    }),
  ).rejects.toThrow('Incomplete sweep')
})

it('keeps implementation and test together across directories', () => {
  const files = [
    { path: 'src/count.js', size: 300 },
    { path: 'src/other.js', size: 250 },
    { path: 'tests/count.test.js', size: 100 },
  ]
  expect(partition(files).map((p) => p.files)).toEqual([[files[0], files[2]], [files[1]]])
})

it('runs the extra branch only for the largest part and shares the other changed paths', async () => {
  writeFileSync(join(dir, 'more.js'), 'x\n'.repeat(650))
  git('add', 'more.js')
  snapshot('const n = 3\n')
  const branches = []
  const result = await review('HEAD~1', 'fixture', async (_, directory, path, prompt) => {
    writeFileSync(path, 'context')
    const file = path.includes('/0') ? 'count.js' : 'more.js'
    if (prompt.startsWith('Review this')) {
      expect(prompt).toContain(
        `Other parts cover ["${file === 'count.js' ? 'more.js' : 'count.js'}"]`,
      )
      return JSON.stringify({ requests: [{ path: file, line: 1 }] })
    }
    branches.push(path.slice(directory.length + 1))
    return JSON.stringify({
      findings: [],
      checks: path.endsWith('sweep.jsonl')
        ? [{ path: file, outcome: 'checked first line' }]
        : Array.from({ length: 16 }, (_, i) => String(i)),
    })
  })
  expect(result.findings).toHaveLength(0)
  expect(branches).toHaveLength(7)
  expect(branches.filter((p) => p.endsWith('extra.jsonl'))).toEqual(['1-extra.jsonl'])
})

it('fills remaining space in an existing part before adding another review', () => {
  const files = [410, 520, 190].map((size, i) => ({ path: `file-${i}.js`, size }))
  expect(partition(files).map((p) => p.files)).toEqual([[files[0], files[2]], [files[1]]])
})

it('keeps all files across at most five parts', () => {
  const files = Array.from({ length: 17 }, (_, i) => ({ path: `${i}.js`, size: 700 }))
  const parts = partition(files)
  expect(parts).toHaveLength(5)
  expect(parts.flatMap((p) => p.files)).toEqual(expect.arrayContaining(files))
})

it('does not merge different explanations or truncate a long list', () => {
  const items = Array.from({ length: 75 }, (_, i) => ({ ...finding, message: 'x'.repeat(80) + i }))
  const result = report('base', 'head', [...items, { ...items[0], severity: 'high' }])
  expect(result.github.comments).toHaveLength(75)
  expect(result.findings[0].severity).toBe('high')
  expect(result.findings[0].id).toBe(report('base', 'head', items).findings[0].id)
})

it('requires one evidenced decision per ID and a follow-up commit for fixes', () => {
  const head = git('rev-parse', 'HEAD')
  const r = report(git('rev-parse', 'HEAD~1'), head, [finding])
  const id = r.findings[0].id
  const rejected = {
    id,
    status: 'rejected',
    evidence: 'count.js:1 matches the revised count contract',
  }
  expect(() => check(r, { head, decisions: [rejected] })).not.toThrow()
  expect(() => check(r, { head: r.base, decisions: [rejected] })).toThrow('different')
  for (const decisions of [
    [],
    [rejected, rejected],
    [{ ...rejected, id: 'unknown' }],
    [{ ...rejected, status: 'unresolved' }],
    [{ ...rejected, status: 'deferred' }],
    [{ ...rejected, evidence: ' ' }],
    [{ ...rejected, status: 'fixed', commit: head }],
  ])
    expect(() => check(r, { head, decisions })).toThrow()
  const commit = snapshot('const n = 1\n')
  expect(() =>
    check(r, {
      head,
      decisions: [{ id, status: 'fixed', commit, evidence: 'Restored count in count.js' }],
    }),
  ).not.toThrow()
})
