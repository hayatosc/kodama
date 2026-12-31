import { git } from './review.mjs'

const text = { type: 'string' }
const line = { type: 'integer', minimum: 1 }
const choice = (...values) => ({ type: 'string', enum: values })
const object = (properties, required = Object.keys(properties)) => ({
  type: 'object',
  properties,
  required,
  additionalProperties: false,
})
const records = (properties) => ({ type: 'array', items: object(properties) })
const before = { type: 'boolean', description: 'Read the base instead of the head.' }
const path = { type: 'string', description: 'Repository-relative path.' }
const search = { pattern: text, path, before, limit: line }

export const tools = [
  {
    name: 'read',
    description:
      'Read numbered lines of a tracked regular file. offset starts at 1. Use diff=true for the numbered patch of any changed file instead.',
    parameters: object({ path, offset: line, limit: line, before, diff: { type: 'boolean' } }, [
      'path',
    ]),
  },
  {
    name: 'grep',
    description:
      'Search tracked files for a literal single-line string, optionally under path. No regex.',
    parameters: object(search, ['pattern']),
  },
  {
    name: 'find',
    description:
      'Find tracked files containing a literal substring in their path, optionally under path.',
    parameters: object(search, ['pattern']),
  },
  {
    name: 'ls',
    description: 'List a tracked directory. Defaults to the repository root.',
    parameters: object({ path, before, limit: line }, []),
  },
  {
    name: 'report',
    description:
      'Record problems as you go. Use any number of findings. Anchor to changed lines in this part. Each message must stand alone: name the code, trigger, wrong result and impact.',
    parameters: object({
      findings: records({
        path,
        line,
        side: choice('LEFT', 'RIGHT'),
        severity: choice('low', 'medium', 'high'),
        message: text,
      }),
    }),
  },
  {
    name: 'finish',
    description:
      'Finish this step. Leave out records until requested. For suspects, place is path:line and checked identifies the decisive line. For files, give each risk and how it was settled, test gaps, and text or structure issues.',
    parameters: object(
      {
        suspects: records({
          place: text,
          failure: text,
          checked: text,
          outcome: choice('reported', 'prevented'),
        }),
        files: records({
          file: text,
          risks: records({ risk: text, settled: text }),
          untested: text,
          text_and_structure: text,
        }),
      },
      [],
    ),
  },
]

function tree(revision) {
  const blobs = new Map()
  for (const entry of git('ls-tree', '-rz', revision).split('\0')) {
    const match = /^100(?:644|755) blob ([0-9a-f]+)\t/.exec(entry)
    if (match) blobs.set(entry.slice(match[0].length), match[1])
  }
  return blobs
}

const error = (text) => ({ text, isError: true })
const maxChars = 32_000

function readLines(source, offset, limit) {
  let start = 0,
    current = 1,
    text = ''
  while (start < source.length && current < offset + limit) {
    let end = source.indexOf('\n', start)
    if (end < 0) end = source.length
    if (current >= offset) {
      if (text.length + end - start > maxChars && text) break
      text += `${current}: ${source.slice(start, Math.min(end, start + maxChars))}\n`
      if (end - start > maxChars) text += '[line truncated]\n'
    }
    current++
    start = end + 1
  }
  if (!text) return error('No lines at that offset.')
  if (start < source.length) text += `[More lines: use offset ${current}]`
  return { text, start: offset, end: current - 1 }
}

function grep(revision, path, pattern, limit) {
  try {
    const results = git(
      'grep',
      '--no-recurse-submodules',
      '--no-textconv',
      '--no-color',
      '-n',
      '-I',
      '-F',
      '-m',
      '10',
      '-e',
      pattern,
      revision,
      '--',
      ...(path ? [path] : []),
    )
    const lines = results.split('\n', limit + 1)
    return {
      text: lines
        .slice(0, limit)
        .map((line) => line.slice(revision.length + 1, revision.length + 501))
        .join('\n')
        .slice(0, maxChars),
    }
  } catch (cause) {
    if (cause.status === 1) return { text: 'No matches.' }
    return error('Search not available or too broad. Narrow the path or pattern.')
  }
}

export function repository(base, head, files) {
  const patches = new Map(files.map((file) => [file.path, file.patch]))
  const after = tree(head)
  const prior = tree(base)
  function lookup(name, args) {
    let {
      path = '.',
      before = false,
      diff = false,
      offset = 1,
      limit = name === 'read' ? 2000 : 100,
      pattern,
    } = args
    if (
      typeof path !== 'string' ||
      !path ||
      path.startsWith('/') ||
      path.includes('\0') ||
      path.split('/').includes('..')
    )
      return error('Expected a repository-relative path.')
    path = path.replace(/^\.\//, '').replace(/\/$/, '')
    if (path === '.') path = ''
    if (
      typeof before !== 'boolean' ||
      typeof diff !== 'boolean' ||
      !Number.isSafeInteger(offset) ||
      offset < 1 ||
      !Number.isSafeInteger(limit) ||
      limit < 1
    )
      return error('Invalid lookup options.')
    const blobs = before ? prior : after
    if (name === 'read') {
      if (diff)
        return patches.has(path)
          ? readLines(patches.get(path), offset, Math.min(limit, 2000))
          : error('Not a changed file.')
      const oid = blobs.get(path)
      if (!oid) return error('Not a tracked regular file.')
      let source
      try {
        // Only IDs from the pinned tree reach cat-file. Never resolve a model-supplied revision or open a working-tree path.
        source = git('cat-file', 'blob', oid)
      } catch {
        return error('Blob unavailable or too large to read.')
      }
      if (source.includes('\0')) return error('Binary file.')
      const result = readLines(source, offset, Math.min(limit, 2000))
      if (!before && !result.isError) result.headPath = path
      return result
    }
    limit = Math.min(limit, 500)
    if (
      name !== 'ls' &&
      (typeof pattern !== 'string' ||
        !pattern.trim() ||
        pattern.length > 1024 ||
        /[\r\n\0]/.test(pattern))
    )
      return error('Expected a literal single-line pattern.')
    if (name === 'grep') return grep(before ? base : head, path, pattern, limit)
    const entries = new Set()
    const prefix = path ? `${path}/` : ''
    for (const file of blobs.keys()) {
      if (!file.startsWith(prefix)) continue
      if (name === 'find') {
        if (file.includes(pattern)) entries.add(file)
      } else {
        const slash = file.indexOf('/', prefix.length)
        entries.add(file.slice(prefix.length, slash < 0 ? file.length : slash + 1))
      }
      if (entries.size === limit) break
    }
    return { text: [...entries].join('\n').slice(0, maxChars) || 'No matches.' }
  }
  return { lookup, modified: (path) => prior.has(path) && after.has(path) }
}
