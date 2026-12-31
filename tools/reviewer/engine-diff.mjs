import { posix } from 'node:path'

const generated =
  /(?:^|\/)(?:package-lock\.json|[^/]*\.lock|[^/]*lock\.yaml|go\.sum)$|\.(?:svg|snap|map|min\.\w+|png|jpg|csv|ipynb|pbxproj)$|(?:^|\/)(?:node_modules|vendor|dist|build)\//
const documentation = /\.(?:md|mdx|rst|txt|adoc)$/i
const tests =
  /(?:^|\/)(?:tests?|specs?|__tests__|e2e|testing)\/|(?:_test|_spec|\.test|\.spec|Tests?|Spec)\.\w+$|(?:^|\/)test_[^/]+$/
const target = 500
const most = 5
const sum = (files, key) => files.reduce((total, file) => total + file[key], 0)

function range(start, length) {
  const first = Number(start)
  return [first, first + Math.max(1, Number(length ?? 1)) - 1]
}

function describe(file) {
  const { path, patch, size } = file
  const priority = generated.test(path)
    ? 3
    : documentation.test(path)
      ? 2
      : tests.test(path)
        ? 1
        : 0
  const kind =
    priority === 1
      ? 'test'
      : priority > 1 || posix.basename(path).startsWith('.')
        ? 'other'
        : 'logic'
  const hunks = []
  if (kind !== 'other') {
    const header = /(?:^|\n)@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/g
    for (const [, left, removed, right, added] of patch.matchAll(header)) {
      hunks.push({ LEFT: range(left, removed), RIGHT: range(right, added) })
    }
  }
  return {
    ...file,
    kind,
    hunks,
    priority,
    weight: documentation.test(path) ? size * 0.3 : size,
    shown: true,
  }
}

function fit(files) {
  let remaining = 400_000
  if (files.reduce((size, file) => size + file.patch.length, 0) <= remaining) return
  for (const file of files.toSorted(
    (a, b) => a.priority - b.priority || a.patch.length - b.patch.length,
  )) {
    file.shown = file.priority < 3 && file.patch.length <= Math.min(remaining, 60_000)
    if (file.shown) remaining -= file.patch.length
  }
}

function similarities(files) {
  const frequency = new Map()
  const features = files.map(({ path, patch, shown }) => {
    const stem = posix
      .basename(path)
      .toLowerCase()
      .replace(/(?:\.\w+)+$/, '')
      .replace(/[._-]?(?:tests?|spec|stories|e2e)$/, '')
      .replace(/^[_\-.]+|[_\-.]+$/g, '')
      .replace(/^test_/, '')
    const words = new Set()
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
      for (const word of a.words) if (b.words.has(word)) score += 1 / (frequency.get(word) - 1)
      return score
    }),
  )
}

function groupFiles(files) {
  // Bound the all-pairs work for unusually wide changes, without dropping files.
  if (files.length > 256) {
    const bins = Array.from({ length: most }, () => ({ indices: [], weight: 0 }))
    for (const [index, file] of files.entries()) {
      const bin = bins.reduce((a, b) => (a.weight <= b.weight ? a : b))
      bin.indices.push(index)
      bin.weight += file.weight
    }
    return bins.filter((b) => b.indices.length)
  }
  const scores = similarities(files)
  const groups = files.map((file, i) => ({ indices: [i], weight: file.weight, id: i }))
  while (groups.length > 1) {
    let best = -1,
      left,
      right
    for (const [i, a] of groups.entries()) {
      for (let j = i + 1; j < groups.length; j++) {
        const b = groups[j]
        if (a.weight + b.weight > target * 1.2) continue
        const score = scores[a.id][b.id]
        if (score >= best) {
          best = score
          left = a
          right = b
        }
      }
    }
    if (!left) break
    groups.splice(groups.indexOf(right), 1)
    // Average linkage: each cross-group file pair has equal weight.
    for (const { id } of groups) {
      const a = left.indices.length,
        b = right.indices.length
      const score = (scores[left.id][id] * a + scores[right.id][id] * b) / (a + b)
      scores[left.id][id] = scores[id][left.id] = score
    }
    left.indices.push(...right.indices)
    left.weight += right.weight
  }
  while (groups.length > most) {
    groups.sort((a, b) => a.weight - b.weight)
    const [next] = groups.splice(1, 1)
    groups[0].indices.push(...next.indices)
    groups[0].weight += next.weight
  }
  return groups
}

export function reviewParts(changes) {
  if (!changes.length) return []
  const files = changes.map(describe)
  fit(files)
  const large = sum(files, 'weight') > 450
  const groups = large ? groupFiles(files) : [{ indices: files.map((_, i) => i) }]
  return groups
    .map(({ indices }) => indices.sort((a, b) => a - b))
    .sort((a, b) => a[0] - b[0])
    .map((indices) => {
      const filesInPart = indices.map((i) => files[i])
      let lines = 0
      for (const file of filesInPart) {
        if (file.kind !== 'logic') continue
        for (const {
          RIGHT: [start, end],
        } of file.hunks)
          lines += end - start + 1
      }
      const minimum = Math.min(16, Math.max(5, Math.round(lines / 18)))
      return { files: filesInPart, size: sum(filesInPart, 'size'), large, minimum }
    })
}
