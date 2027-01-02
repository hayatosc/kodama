import { expect, it } from 'vite-plus/test'
import { compactionBytes, compactMoves, patchBytes } from './reviewer-moves.js'
import type { ReviewMove } from './reviewer-github.js'
import type { ReviewPatch } from '@kodama/agents/protocol'

const old: ReviewPatch = {
  path: 'old file',
  modified: false,
  patch: 'deleted file mode 100644\n@@ -1,4 +0,0 @@\nL1 -one\nL2 -two\nL3 -three\nL4 -four\n',
}
const current: ReviewPatch = {
  path: 'new file',
  modified: false,
  patch: 'new file mode 100644\n@@ -0,0 +1,5 @@\nR1 +one\nR2 +2\nR3 +extra\nR4 +three\nR5 +4\n',
}
const move: ReviewMove = { filename: current.path, previous_filename: old.path, changes: 0 }
const metadata = 'rename from old file\nrename to new file\n'
const patch = '@@ -1,2 +1,3 @@ section\n one\n-two\n+2\n+extra\n@@ -4 +5 @@\n-four\n+4'
const edited = { ...move, changes: 5, patch }

it('counts JSON escapes, separators and multibyte characters at the byte boundary', () => {
  const files = [old, { ...current, patch: '界\n"\\' }]
  const bytes = new TextEncoder().encode(JSON.stringify(files)).length
  expect(patchBytes(files, bytes)).toBe(bytes)
  expect(patchBytes(files, bytes - 1)).toBe(Infinity)
})

it('does not expand a small delta into an oversized source pair', () => {
  const text = 'x'.repeat(compactionBytes / 2)
  const files = [
    { ...old, patch: `@@ -1 +0,0 @@\nL1 -${text}` },
    { ...current, patch: `@@ -0,0 +1 @@\nR1 +${text}` },
  ]
  const scoped = [current]
  expect(compactMoves(files, [move], scoped)).toBe(scoped)
})

it('keeps both sides intact when a dense move exceeds the row budget', () => {
  const rows = Array.from({ length: 50_000 }, (_, i) => i + 1)
  const files = [
    { ...old, patch: `@@ -1,50000 +0,0 @@\n${rows.map((n) => `L${n} -`).join('\n')}` },
    { ...current, patch: `@@ -0,0 +1,50000 @@\n${rows.map((n) => `R${n} +`).join('\n')}` },
  ]
  expect(compactMoves(files, [move])).toBe(files)
})

it('anchors only the verified GitHub changes at the new path and keeps unrelated files in order', () => {
  const other = { path: 'other', modified: true, patch: 'R1 +other' }
  expect(compactMoves([old, other, current], [edited])).toEqual([
    other,
    {
      ...current,
      modified: true,
      patch:
        metadata +
        '@@ -1,2 +1,3 @@ section\n one\nL2 -two\nR2 +2\nR3 +extra\n@@ -4 +5 @@\nL4 -four\nR5 +4\n',
    },
  ])
})

it('uses the full source to verify edits on a previously moved path without restoring unrelated files', () => {
  const unrelated = { path: 'earlier', modified: true, patch: 'R1 +earlier' }
  const scope = [{ ...current, patch: 'Latest edits: R2\nR2 +2' }]
  expect(compactMoves([old, current, unrelated], [edited], scope)).toEqual(
    compactMoves([old, current], [edited]),
  )
  expect(compactMoves([old, current, unrelated], [edited], [unrelated])).toEqual([unrelated])
})

it('marks the latest edit when the follow-up itself renames a previously edited file', () => {
  const files = [old, current]
  const latest = {
    ...edited,
    status: 'renamed' as const,
    additions: 1,
    deletions: 1,
    patch: '@@ -5 +5 @@\n-four\n+4',
  }
  expect(compactMoves(files, [edited], files, [latest])).toEqual([
    {
      path: current.path,
      modified: true,
      patch: 'Latest edits: R5\n' + metadata + '@@ -4 +5 @@\nL4 -four\nR5 +4\n',
    },
  ])
})

it('keeps pure moves as metadata with no invented anchors', () => {
  const same = { ...current, patch: '@@ -0,0 +1,4 @@\nR1 +one\nR2 +two\nR3 +three\nR4 +four\n' }
  expect(compactMoves([same, old], [move])).toEqual([{ ...same, patch: metadata }])
  const elsewhere = { ...old, path: 'elsewhere' }
  const unsafe = { ...same, path: 'new\nfile' }
  expect(
    compactMoves(
      [same, old, elsewhere, unsafe],
      [move, { ...move, filename: unsafe.path, previous_filename: elsewhere.path }],
    ),
  ).toEqual([{ ...same, patch: metadata }, elsewhere, unsafe])
  const empty = [
    { ...old, patch: 'deleted file mode 100644\nindex e69de29..0000000\n' },
    { ...current, patch: 'new file mode 100644\nindex 0000000..e69de29\n' },
  ]
  expect(compactMoves(empty, [move])).toEqual([{ ...same, patch: metadata }])
  const executable = { ...same, patch: `new file mode 100755\n${same.patch}` }
  expect(compactMoves([old, executable], [move])).toEqual([
    { ...same, patch: `old mode 100644\nnew mode 100755\n${metadata}` },
  ])
})

it('numbers zero-length ranges and preserves missing-newline markers', () => {
  const marker = '\\ No newline at end of file'
  const files = [
    { ...old, patch: `@@ -1,2 +0,0 @@\nL1 -one\nL2 -two\n${marker}\n` },
    { ...current, patch: '@@ -0,0 +1,2 @@\nR1 +zero\nR2 +one\n' },
  ]
  const change = `@@ -0,0 +1 @@\n+zero\n@@ -2 +2,0 @@\n-two\n${marker}`
  expect(compactMoves(files, [{ ...move, changes: 2, patch: change }])).toEqual([
    {
      ...current,
      modified: true,
      patch: metadata + `@@ -0,0 +1 @@\nR1 +zero\n@@ -2 +2,0 @@\nL2 -two\n${marker}\n`,
    },
  ])
})

it('keeps the Action files for missing, ambiguous or inconsistent pairs', () => {
  for (const files of [
    [old],
    [current],
    [old, current, old],
    [current, { ...old, modified: true }],
    [current, { ...old, patch: 'L1 -extra\n' + old.patch }],
    [current, { ...old, patch: old.patch.replace('L3', 'L4') }],
    [old, { ...current, patch: current.patch.replace('three', 'different gap') }],
  ])
    expect(compactMoves(files, [edited])).toBe(files)
  const files = [old, current]
  expect(compactMoves(files, [edited, { ...move, filename: 'another' }])).toBe(files)
  for (const change of [
    move,
    { ...edited, patch: undefined },
    { ...edited, changes: 4 },
    ...[
      'not a patch',
      patch.replace('one', 'other'),
      patch.replace('-two', '-wrong'),
      patch.replace('+4', '+wrong'),
      patch.replace('+5', '+6'),
      patch.replace('-1,2', '-1,3'),
      patch.slice(0, -3),
    ].map((patch) => ({ ...edited, patch })),
  ])
    expect(compactMoves(files, [change])).toBe(files)
})
