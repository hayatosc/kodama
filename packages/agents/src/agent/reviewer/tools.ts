import { arr, bool, compile, int, obj, oneOf, opt, str } from '@earendil-works/pi-schema'
import type { ReviewLookup } from '../../protocol.ts'

const text = str({ pattern: '\\S' })
const line = int({ minimum: 1, maximum: Number.MAX_SAFE_INTEGER })
const before = opt(bool({ description: 'Read the base instead of the head.' }))
const path = str({ description: 'Repository-relative path.', minLength: 1 })
const listing = { path: opt(path), before, limit: opt(line) }
const search = obj({ pattern: str({ maxLength: 1024, pattern: '\\S' }), ...listing })
const read = obj({ path, offset: opt(line), limit: opt(line), before, diff: opt(bool()) })
const ls = obj(listing)
const finding = obj({
  path,
  line,
  side: oneOf(['LEFT', 'RIGHT']),
  severity: oneOf(['low', 'medium', 'high']),
  message: text,
})
const suspect = obj({
  place: text,
  failure: text,
  checked: text,
  outcome: oneOf(['reported', 'prevented']),
})
const fileCheck = obj({
  file: path,
  risks: arr(obj({ risk: text, settled: text })),
  untested: text,
  text_and_structure: text,
})

// Validate individual records so a malformed entry cannot discard its valid siblings.
export const isFinding = compile(finding).check
export const isSuspect = compile(suspect).check
export const isFileCheck = compile(fileCheck).check

const isSearch = compile(search).check
const lookupChecks = {
  read: compile(read).check,
  grep: isSearch,
  find: isSearch,
  ls: compile(ls).check,
}

export function validLookup(
  name: ReviewLookup['name'],
  args: Record<string, unknown>,
): args is ReviewLookup['args'] {
  const { path, pattern } = args
  if (!lookupChecks[name](args)) return false
  if (
    typeof path === 'string' &&
    (path.startsWith('/') || path.includes('\0') || path.split('/').includes('..'))
  )
    return false
  return typeof pattern !== 'string' || (pattern.length <= 1024 && !/[\r\n\0]/.test(pattern))
}

export const tools = [
  {
    name: 'read',
    description:
      'Read numbered lines of a tracked regular file. offset starts at 1. Use diff=true for the numbered patch of any changed file instead.',
    parameters: read,
  },
  {
    name: 'grep',
    description:
      'Search tracked files for a literal single-line string, optionally under path. No regex.',
    parameters: search,
  },
  {
    name: 'find',
    description:
      'Find tracked files containing a literal substring in their path, optionally under path.',
    parameters: search,
  },
  {
    name: 'ls',
    description: 'List a tracked directory. Defaults to the repository root.',
    parameters: ls,
  },
  {
    name: 'report',
    description:
      'Record problems as you go. Use any number of findings. Anchor to changed lines in this part. Each message must stand alone: name the code, trigger, wrong result and impact.',
    parameters: obj({ findings: arr(finding) }),
  },
  {
    name: 'finish',
    description:
      'Finish this step. Leave out records until requested. For suspects, place is path:line and checked identifies the decisive line. For files, give each risk and how it was settled, test gaps, and text or structure issues.',
    parameters: obj({ suspects: opt(arr(suspect)), files: opt(arr(fileCheck)) }),
  },
] as const
