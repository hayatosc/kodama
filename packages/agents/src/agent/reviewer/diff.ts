import type { ReviewPatch } from '../../protocol.ts'

type Range = [number, number]
interface Hunk {
  LEFT: Range
  RIGHT: Range
}

type Change = ReturnType<typeof describe>
export interface ReviewPart {
  files: Change[]
  size: number
  large: boolean
  batched: boolean
  minimum: number
}

function basename(path: string) {
  return path.slice(path.lastIndexOf('/') + 1)
}

const generated =
  /(?:^|\/)(?:package-lock\.json|[^/]*\.lock|[^/]*lock\.yaml|go\.sum)$|\.(?:svg|snap|map|min\.\w+|png|jpg|csv|ipynb|pbxproj)$|(?:^|\/)(?:node_modules|vendor|dist|build)\//
const documentation = /\.(?:md|mdx|rst|txt|adoc)$/i
const tests =
  /(?:^|\/)(?:tests?|specs?|__tests__|e2e|testing)\/|(?:_test|_spec|\.test|\.spec|Tests?|Spec)\.\w+$|(?:^|\/)test_[^/]+$/
const target = 500
const targetFiles = 40
const batchCharacters = 240_000
const most = 5
const sum = (files: Change[], key: 'weight' | 'size') =>
  files.reduce((total, file) => total + file[key], 0)

function range(start: string | undefined, length: string | undefined): Range {
  const first = Number(start)
  return [first, first + Math.max(1, Number(length ?? 1)) - 1]
}

function describe(file: ReviewPatch) {
  const { path, patch } = file
  const lines = { LEFT: new Set<number>(), RIGHT: new Map<number, string>() }
  const changed = /(?:^|\n)(?:L(\d+) -|R(\d+) \+([^\r\n]*))/g
  for (const [, removed, added, content] of patch.matchAll(changed)) {
    if (removed) lines.LEFT.add(Number(removed))
    if (added) lines.RIGHT.set(Number(added), content ?? '')
  }
  const size = lines.LEFT.size + lines.RIGHT.size
  const priority = generated.test(path)
    ? 3
    : documentation.test(path)
      ? 2
      : tests.test(path)
        ? 1
        : 0
  const kind =
    priority === 1 ? 'test' : priority > 1 || basename(path).startsWith('.') ? 'other' : 'logic'
  const hunks: Hunk[] = []
  if (kind !== 'other') {
    const header = /(?:^|\n)@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/g
    for (const [, left, removed, right, added] of patch.matchAll(header)) {
      hunks.push({ LEFT: range(left, removed), RIGHT: range(right, added) })
    }
  }
  const move = /^(?:old mode \d+\nnew mode \d+\n)?rename from (.+)\nrename to .+$/m.exec(patch)
  return {
    ...file,
    rename: move?.[0],
    previousPath: move?.[1],
    lines,
    size,
    kind,
    hunks,
    priority,
    weight: documentation.test(path) ? size * 0.3 : size,
    shown: true,
  }
}

function fit(files: Change[], remaining = 400_000) {
  if (files.reduce((size, file) => size + file.patch.length, 0) <= remaining) return
  for (const file of files.toSorted(
    (a, b) => a.priority - b.priority || a.patch.length - b.patch.length,
  )) {
    file.shown = file.priority < 3 && file.patch.length <= Math.min(remaining, 60_000)
    if (file.shown) remaining -= file.patch.length
  }
}

function similarities(files: Change[]) {
  const frequency = new Map<string, number>()
  const features = files.map(({ path, patch, shown }) => {
    const stem = basename(path)
      .toLowerCase()
      .replace(/(?:\.\w+)+$/, '')
      .replace(/[._-]?(?:tests?|spec|stories|e2e)$/, '')
      .replace(/^[_\-.]+|[_\-.]+$/g, '')
      .replace(/^test_/, '')
    const words = new Set<string>()
    if (shown) {
      for (const line of patch.split('\n')) {
        if (!/^(?:[RL]\d+ [+-]|\+\+\+|---)/.test(line)) continue
        for (const word of line.match(/[A-Za-z_$][\w$]{4,}/g) ?? []) words.add(word)
      }
    }
    for (const word of words) frequency.set(word, (frequency.get(word) ?? 0) + 1)
    return { words, stem, dirs: path.split('/').slice(0, -1) }
  })
  return features.map((a) =>
    features.map((b) => {
      if (a === b) return 0
      let common = 0
      while (common < a.dirs.length && a.dirs[common] === b.dirs[common]) common++
      let score =
        (a.stem === b.stem ? 8 : 0) + (2 * common) / Math.max(a.dirs.length, b.dirs.length, 1)
      for (const word of a.words)
        if (b.words.has(word)) score += 1 / ((frequency.get(word) ?? 2) - 1)
      return score
    }),
  )
}

function at<T>(items: T[], index: number): T {
  const item = items[index]
  if (item === undefined) throw new Error('Missing review group entry')
  return item
}

interface Group {
  indices: number[]
  weight: number
}

function groupFiles(files: Change[]): Group[] {
  const anchors = files.filter((file) => file.size).length
  if (files.length > targetFiles) {
    // Keep files intact. Seed with the heaviest edits before assigning moves without anchors.
    const load = (file: Change) => Math.max(file.weight, target / targetFiles)
    const total = files.reduce((n, file) => n + Math.min(target, load(file)), 0)
    const length = Math.min(most, anchors || most, Math.ceil(total / target))
    const bins = Array.from({ length }, (): Group => ({ indices: [], weight: 0 }))
    for (const [index, file] of [...files.entries()].sort(([, a], [, b]) => b.weight - a.weight)) {
      const bin = bins.reduce((a, b) => (a.weight <= b.weight ? a : b))
      bin.indices.push(index)
      bin.weight += load(file)
    }
    return bins
  }
  const scores = similarities(files)
  const groups = files.map((file, i) => ({ indices: [i], weight: file.weight, id: i }))
  while (groups.length > 1) {
    let best = -1,
      left,
      right
    for (const [i, a] of groups.entries()) {
      for (let j = i + 1; j < groups.length; j++) {
        const b = at(groups, j)
        if (a.weight + b.weight > target * 1.2) continue
        const score = at(at(scores, a.id), b.id)
        if (score >= best) {
          best = score
          left = a
          right = b
        }
      }
    }
    if (!left || !right) break
    groups.splice(groups.indexOf(right), 1)
    // Average linkage: each cross-group file pair has equal weight.
    const a = left.indices.length,
      b = right.indices.length
    const leftScores = at(scores, left.id),
      rightScores = at(scores, right.id)
    for (const { id } of groups) {
      const score = (at(leftScores, id) * a + at(rightScores, id) * b) / (a + b)
      leftScores[id] = at(scores, id)[left.id] = score
    }
    left.indices.push(...right.indices)
    left.weight += right.weight
  }
  while (groups.length > most) {
    groups.sort((a, b) => a.weight - b.weight)
    const first = at(groups, 0)
    const next = at(groups, 1)
    groups.splice(1, 1)
    first.indices.push(...next.indices)
    first.weight += next.weight
  }
  return groups
}

function batches(files: Change[]) {
  const groups: Group[] = []
  for (const [index, file] of files.entries()) {
    let group = groups.at(-1)
    if (
      !group ||
      group.indices.length >= targetFiles ||
      group.weight + file.patch.length > batchCharacters
    ) {
      group = { indices: [], weight: 0 }
      groups.push(group)
    }
    group.indices.push(index)
    group.weight += file.patch.length
  }
  return groups
}

export function reviewParts(changes: ReviewPatch[]): ReviewPart[] {
  if (!changes.length) return []
  const files = changes.map(describe)
  const batched = files.length > most * targetFiles
  if (!batched) fit(files)
  const large = files.length > targetFiles || sum(files, 'weight') > 450
  const groups = batched
    ? batches(files)
    : large
      ? groupFiles(files)
      : [{ indices: files.map((_, i) => i) }]
  return groups
    .map(({ indices }) => indices.sort((a, b) => a - b))
    .sort((a, b) => at(a, 0) - at(b, 0))
    .map((indices) => {
      const filesInPart = indices.map((i) => at(files, i))
      if (batched) fit(filesInPart, batchCharacters)
      let lines = 0
      for (const file of filesInPart) {
        if (file.kind !== 'logic') continue
        for (const {
          RIGHT: [start, end],
        } of file.hunks)
          lines += end - start + 1
      }
      const minimum = Math.min(16, Math.max(5, Math.round(lines / 18)))
      return { files: filesInPart, size: sum(filesInPart, 'size'), large, batched, minimum }
    })
}
