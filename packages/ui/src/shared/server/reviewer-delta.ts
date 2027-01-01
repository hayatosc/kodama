import type { ReviewChange } from './reviewer-github.js'
import type { ReviewPatch } from '@kodama/agents/protocol'

const header = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/u
const context = 8
const noNewline = '\\ No newline at end of file'

function isContext(row: string | undefined) {
  return row === '' || row?.startsWith(' ')
}

function addedLines({ status, patch, additions, deletions }: ReviewChange) {
  if (status !== 'modified' || !patch || !additions) return
  const added = new Map<number, string>()
  let left = 1,
    right = 1,
    endLeft = 1,
    endRight = 1,
    deleting = false
  for (const row of patch.replace(/\n$/u, '').split('\n')) {
    if (row === noNewline) continue
    const hunk = header.exec(row)
    if (hunk) {
      if (deleting || left !== endLeft || right !== endRight) return
      left = Number(hunk[1]) + Number(hunk[2] === '0')
      right = Number(hunk[3])
      if (left < endLeft || left - endLeft !== right - endRight) return
      endLeft = left + Number(hunk[2] ?? 1)
      endRight = right + Number(hunk[4] ?? 1)
    } else if (row.startsWith('-')) {
      deleting = true
      deletions--
      left++
    } else if (row.startsWith('+')) {
      deleting = false
      added.set(right++, row.slice(1))
    } else if (isContext(row) && !deleting) {
      left++
      right++
    } else return
  }
  if (!deleting && left === endLeft && right === endRight && !deletions && added.size === additions)
    return added
}

function windows(rows: string[], added: Map<number, string>) {
  const ranges: { start: number; end: number }[] = []
  let removed: number | undefined
  for (const [i, row] of rows.entries()) {
    if (row.startsWith('L')) removed ??= i
    else if (isContext(row)) removed = undefined
    const anchor = /^R(\d+) \+(.*)$/su.exec(row)
    if (!anchor || added.get(Number(anchor[1])) !== anchor[2]) continue
    added.delete(Number(anchor[1]))
    const start = Math.max(0, (removed ?? i) - context)
    const end = Math.min(rows.length, i + context + 1)
    const last = ranges.at(-1)
    if (last && last.end >= start) last.end = end
    else ranges.push({ start, end })
  }
  return ranges
}

export function narrowPatch(file: ReviewPatch, change: ReviewChange): ReviewPatch {
  const added = addedLines(change)
  if (!added) return file
  const targets: { start: number; end: number }[] = []
  for (const line of added.keys()) {
    const last = targets.at(-1)
    if (last && last.end + 1 === line) last.end = line
    else targets.push({ start: line, end: line })
  }
  const output: string[] = []
  for (const section of file.patch.replace(/\n$/u, '').split(/\n(?=@@ )/u)) {
    if (!section.startsWith('@@ ')) {
      output.push(section)
      continue
    }
    const hunk = header.exec(section)
    if (!hunk) return file
    const rows = section.split('\n').slice(1)
    const firstLeft = Number(hunk[1]) + Number(hunk[2] === '0')
    const firstRight = Number(hunk[3])
    let left = firstLeft
    let right = firstRight
    let cursor = 0
    function advance(to: number) {
      while (cursor < to) {
        const row = rows[cursor++]
        if (row === noNewline) continue
        if (isContext(row)) {
          left++
          right++
        } else if (row?.startsWith(`L${left} -`)) left++
        else if (row?.startsWith(`R${right} +`)) right++
        else return false
      }
      return true
    }
    for (const { start, end } of windows(rows, added)) {
      if (!advance(start)) return file
      const old = left,
        head = right
      if (!advance(end)) return file
      if (start === 0 && end === rows.length) output.push(section)
      else {
        output.push(`@@ -${left === old ? old - 1 : old},${left - old} +${head},${right - head} @@`)
        output.push(rows.slice(start, end).join('\n'))
      }
    }
    if (
      !advance(rows.length) ||
      left - firstLeft !== Number(hunk[2] ?? 1) ||
      right - firstRight !== Number(hunk[4] ?? 1)
    )
      return file
  }
  if (added.size) return file
  const focus = targets
    .map(({ start, end }) => (start === end ? `R${start}` : `R${start}-R${end}`))
    .join(', ')
  return { ...file, patch: `Latest edits: ${focus}\n${output.join('\n')}\n` }
}

export function reviewDelta(
  files: ReviewPatch[],
  changes: ReviewChange[] | undefined,
): ReviewPatch[] {
  if (!changes) return files
  const paths = new Map<string, ReviewChange>()
  for (const change of changes) {
    const { filename, previous_filename: previous, status } = change
    if ((status === 'renamed' || status === 'copied') && !previous) return files
    if (paths.has(filename) || (previous && paths.has(previous))) return files
    paths.set(filename, change)
    if (previous) paths.set(previous, change)
  }
  const result: ReviewPatch[] = []
  for (const file of files) {
    const change = paths.get(file.path)
    if (!change) continue
    if (!/(?:^|\n)(?:L\d+ -|R\d+ \+)/u.test(file.patch)) return files
    const destination =
      change.status === 'renamed' && file.path === change.filename && !file.modified
    result.push(narrowPatch(file, destination ? { ...change, status: 'modified' } : change))
    paths.delete(file.path)
  }
  if (paths.size) return files
  if (result.length === files.length && result.every((file, i) => file === files[i])) return files
  return result
}
