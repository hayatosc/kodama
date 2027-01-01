import { expect, it } from 'vite-plus/test'
import { reviewDelta } from './reviewer-delta.js'
import type { ReviewChange } from './reviewer-github.js'
import type { ReviewPatch } from '@kodama/agents/protocol'

const prefix = 'diff --git a/file b/file\n--- a/file\n+++ b/file\n'
const first = '@@ -1,3 +1,3 @@\n before\nL2 -old\nR2 +first\n after\n'
const second = '@@ -30,3 +30,3 @@\n before\nL31 -base\nR31 +second\n after\n'
const file: ReviewPatch = { path: 'file', patch: prefix + first + second, modified: true }
const other = { ...file, path: 'other' }
const change: ReviewChange = {
  filename: file.path,
  status: 'modified',
  additions: 1,
  deletions: 1,
  patch: '@@ -30,3 +30,3 @@ section\n before\n-previous\n+second\n after',
}

it('keeps the original PR anchors and context, never the previous-head deletion', () => {
  expect(reviewDelta([other, file], [change])).toEqual([
    { ...file, patch: 'Latest edits: R31\n' + prefix + second },
  ])
  expect(file.patch).toBe(prefix + first + second)
})

it('counts blank context but not missing-newline markers in both diffs', () => {
  const marker = '\\ No newline at end of file'
  const last = `@@ -30,2 +30,2 @@\n\nL31 -base\n${marker}\nR31 +second\n${marker}\n`
  const numbered = { ...file, patch: prefix + first + last }
  const patch = `@@ -30,2 +30,2 @@\n\n-previous\n${marker}\n+second\n${marker}`
  expect(reviewDelta([numbered], [{ ...change, patch }])).toEqual([
    { ...numbered, patch: 'Latest edits: R31\n' + prefix + last },
  ])
})

it('recomputes both coordinates when trimming a modified hunk with unequal sides', () => {
  const context = ' context\n'
  const replacement = 'L31 -base\nR31 +second\nR32 +extra\n'
  const patch = `@@ -19,25 +19,26 @@\n${context.repeat(12)}${replacement}${context.repeat(12)}`
  expect(reviewDelta([{ ...file, patch }], [change])).toEqual([
    {
      ...file,
      patch: `Latest edits: R31\n@@ -23,16 +23,17 @@\n${context.repeat(8)}${replacement}${context.repeat(7)}`,
    },
  ])
})

it('merges adjacent windows and recomputes hunk ranges within a long PR addition', () => {
  const lines = Array.from({ length: 80 }, (_, i) => `R${i + 1} +line ${i + 1}\n`)
  const added = { ...file, modified: false, patch: `@@ -0,0 +1,80 @@\n${lines.join('')}` }
  const result = reviewDelta(
    [added],
    [
      {
        ...change,
        additions: 3,
        deletions: 3,
        patch:
          '@@ -12,3 +12,3 @@\n-x\n+line 12\n line 13\n-y\n+line 14\n@@ -55 +55 @@\n-z\n+line 55',
      },
    ],
  )
  expect(result).toEqual([
    {
      ...added,
      patch: `Latest edits: R12, R14, R55\n@@ -0,0 +4,19 @@\n${lines.slice(3, 22).join('')}@@ -0,0 +47,17 @@\n${lines.slice(46, 63).join('')}`,
    },
  ])
})

it('retains the affected file for incomplete, malformed, deletion-only or unanchorable edits', () => {
  for (const edit of [
    { patch: undefined },
    { patch: 'not a diff' },
    { patch: '@@ -31,2 +31,2 @@\n-old\n+second' },
    { additions: 2 },
    { deletions: 2 },
    { patch: '@@ -31 +31 @@\n-old\n+not the PR line' },
    { patch: '@@ -30 +30 @@\n-old\n+before' },
    { patch: '@@ -31 +30,0 @@\n-deleted', additions: 0 },
    { patch: '@@ -30,3 +30,2 @@\n-deleted\n before\n-old\n+second', deletions: 2 },
    { patch: `${change.patch}\n@@ -40 +39,0 @@\n-deleted`, deletions: 2 },
  ]) {
    expect(reviewDelta([file, other], [{ ...change, ...edit }])).toEqual([file])
  }
})

it('returns the original array when no files are dropped or narrowed', () => {
  const files = [file, other]
  const deletion = { ...change, patch: '@@ -31 +30,0 @@\n-deleted', additions: 0 }
  expect(reviewDelta(files, [deletion, { ...deletion, filename: other.path }])).toBe(files)
})

it('retains the original file if a numbered PR hunk is incomplete or inconsistent', () => {
  for (const patch of [file.patch.replace('L2 -old\n', ''), file.patch.replace('R2 +', 'R3 +')]) {
    const malformed = { ...file, patch }
    expect(reviewDelta([malformed, other], [change])).toEqual([malformed])
  }
})

it('retains both sides of a rename as separate Action files', () => {
  const old = { ...file, path: 'old', patch: '@@ -1 +0,0 @@\nL1 -original\n', modified: false }
  expect(
    reviewDelta([old, other, file], [{ ...change, status: 'renamed', previous_filename: 'old' }]),
  ).toEqual([old, file])
})

it('keeps the full review for an uncertain comparison, missing dependencies or no PR anchor', () => {
  const files = [file, other]
  expect(reviewDelta(files, undefined)).toBe(files)
  expect(reviewDelta(files, [change, { ...change, filename: 'reverted' }])).toBe(files)
  expect(reviewDelta(files, [{ ...change, status: 'renamed' }])).toBe(files)
  expect(reviewDelta(files, [change, change])).toBe(files)
  const binary = [{ ...file, patch: 'Binary files differ' }, other]
  expect(reviewDelta(binary, [change])).toBe(binary)
  expect(reviewDelta(files, [])).toEqual([])
})
