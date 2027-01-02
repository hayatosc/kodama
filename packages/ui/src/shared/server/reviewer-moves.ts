import { narrowPatch } from './reviewer-delta.js'
import type { ReviewChange, ReviewMove } from './reviewer-github.js'
import type { ReviewPatch } from '@kodama/agents/protocol'

const noNewline = '\\ No newline at end of file'

function header(row: string) {
  const match = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@(?: .*)?$/u.exec(row)
  if (!match) return
  const removed = Number(match[2] ?? 1),
    added = Number(match[4] ?? 1)
  if (!removed && !added) return
  // Empty ranges name the preceding line; nonempty ranges are one-based.
  const left = Number(match[1]) - Number(removed > 0)
  const right = Number(match[3]) - Number(added > 0)
  return { left, right, removed, added }
}

export const compactionBytes = 18_000_000

export function patchBytes(files: ReviewPatch[], limit: number) {
  const encoder = new TextEncoder()
  let bytes = 2 + Math.max(0, files.length - 1)
  if (files.reduce((total, file) => total + file.patch.length, bytes) > limit) return Infinity
  for (const file of files) {
    if (file.patch.length > limit - bytes) return Infinity
    bytes += encoder.encode(JSON.stringify(file)).length
    if (bytes > limit) return Infinity
  }
  return bytes
}

function moveRows(patch: string) {
  const limit = 50_000
  const rows = patch.replace(/\n$/u, '').split('\n', limit + 1)
  return rows.length <= limit ? rows : undefined
}

// Action v1 uses --no-renames: each side is a single, numbered whole-file hunk.
function contents(file: ReviewPatch, side: 'L' | 'R') {
  if (file.modified) return
  const rows = moveRows(file.patch)
  if (!rows) return
  const left = side === 'L'
  const mode = left ? 'deleted file mode ' : 'new file mode '
  let start = rows.findIndex(
    (row) => !row.startsWith(mode) && !/^(?:diff --git |index )/u.test(row),
  )
  if (start < 0) return rows.some((row) => row.startsWith(mode)) ? [] : undefined
  if (rows[start]?.startsWith('--- ') && rows[start + 1]?.startsWith('+++ ')) start += 2
  const marker = rows.at(-1) === noNewline
  if (marker) rows.pop()
  const count = rows.length - start - 1
  const hunk = header(rows[start] ?? '')
  if (!hunk || hunk.left || hunk.right) return
  if (hunk.removed !== (left ? count : 0) || hunk.added !== (left ? 0 : count)) return
  const lines: string[] = []
  for (const row of rows.slice(start + 1)) {
    const prefix = `${side}${lines.length + 1} ${left ? '-' : '+'}`
    if (!row.startsWith(prefix)) return
    lines.push(row.slice(prefix.length) + (marker && lines.length + 1 === count ? '' : '\n'))
  }
  return lines
}

function numbered({ patch, changes }: ReviewMove, before: string[], after: string[]) {
  if (Boolean(patch) !== Boolean(changes)) return
  const rows = patch ? moveRows(patch) : []
  if (!rows) return
  let left = 0,
    right = 0,
    endLeft = 0,
    endRight = 0
  // Verify even the gaps between GitHub hunks against both Action files.
  function gap(a: number, b: number) {
    if (
      left !== endLeft ||
      right !== endRight ||
      a < left ||
      a > before.length ||
      b > after.length ||
      a - left !== b - right
    )
      return false
    while (left < a) if (before[left++] !== after[right++]) return false
    return true
  }
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i] ?? ''
    const hunk = header(row)
    if (hunk) {
      if (!gap(hunk.left, hunk.right)) return
      endLeft = left + hunk.removed
      endRight = right + hunk.added
      continue
    }
    const marker = rows[i + 1] === noNewline
    const text = row.slice(1) + (marker ? '' : '\n')
    if (row.startsWith('-')) {
      if (before[left++] !== text) return
      rows[i] = `L${left} ${row}`
      changes--
    } else if (row.startsWith('+')) {
      if (after[right++] !== text) return
      rows[i] = `R${right} ${row}`
      changes--
    } else if (row === '' || row.startsWith(' ')) {
      if (before[left++] !== text || after[right++] !== text) return
    } else return
    if (marker) i++
  }
  if (!changes && gap(before.length, after.length)) return rows.length ? `${rows.join('\n')}\n` : ''
}

export function compactMoves(
  files: ReviewPatch[],
  moves: ReviewMove[],
  scoped = files,
  changes?: ReviewChange[],
): ReviewPatch[] {
  if (!moves.length) return scoped
  const latest = new Map(changes?.map((change) => [change.filename, change]))
  const sources = new Map(files.map((file) => [file.path, file]))
  if (sources.size !== files.length) return scoped
  const paths = new Map(scoped.map((file) => [file.path, file]))
  let changed = false
  const seen = new Set<string>()
  for (const move of moves) {
    const { filename, previous_filename: previous } = move
    for (const path of [filename, previous]) {
      if (seen.has(path)) return scoped
      seen.add(path)
    }
    if (/[\r\n]/u.test(filename) || /[\r\n]/u.test(previous)) continue
    if (!paths.has(filename) && !paths.has(previous)) continue
    const old = sources.get(previous),
      current = sources.get(filename)
    if (!old || !current) continue
    if (scoped !== files && patchBytes([old, current], compactionBytes) > compactionBytes) continue
    const before = contents(old, 'L'),
      after = contents(current, 'R')
    if (!before || !after) continue
    const body = numbered(move, before, after)
    if (body === undefined) continue
    const oldMode = /^deleted file mode (\d+)$/mu.exec(old.patch)?.[1]
    const newMode = /^new file mode (\d+)$/mu.exec(current.patch)?.[1]
    const modes =
      oldMode && newMode && oldMode !== newMode ? `old mode ${oldMode}\nnew mode ${newMode}\n` : ''
    changed = true
    paths.delete(previous)
    const patch = {
      path: filename,
      modified: move.changes > 0,
      patch: `${modes}rename from ${previous}\nrename to ${filename}\n${body}`,
    }
    const change = latest.get(filename)
    if (change?.status === 'renamed' && change.previous_filename === previous)
      paths.set(filename, narrowPatch(patch, { ...change, status: 'modified' }))
    else paths.set(filename, change ? narrowPatch(patch, change) : patch)
  }
  return changed ? Array.from(paths.values()) : scoped
}
