import { arr, bool, compile, int, obj, oneOf, opt, str } from '@earendil-works/pi-schema'
import type { ReviewLookup } from '../../protocol.ts'
import { maxSuggestionLength } from './suggestion.ts'

const text = str({ pattern: '\\S' })
const line = int({ minimum: 1, maximum: Number.MAX_SAFE_INTEGER })
const before = opt(bool({ description: 'Read the base instead of the head.' }))
const path = str({ description: 'Repository-relative path.', minLength: 1 })
const listing = { path: opt(path), before, limit: opt(line) }
const search = obj({ pattern: str({ maxLength: 1024, pattern: '\\S' }), ...listing })
const read = obj({ path, offset: opt(line), limit: opt(line), before, diff: opt(bool()) })
const ls = obj(listing)
const findingFields = {
  path,
  line,
  side: oneOf(['LEFT', 'RIGHT']),
  severity: oneOf(['low', 'medium', 'high']),
  message: str({
    pattern: '\\S',
    description:
      'One short, self-contained paragraph of 2-3 plain English sentences. Start with the concrete impact, give a trigger or example and an actionable fix. Use inline backticks for short code references.',
  }),
}
const finding = obj({
  ...findingFields,
  suggestion: opt(
    str({
      maxLength: maxSuggestionLength,
      pattern: '\\S',
      description:
        'Only when replacing this changed RIGHT line alone safely fixes the problem. Give the exact replacement line including indentation, without Markdown fences, diff markers or explanation.',
    }),
  ),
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
export const isFinding = compile(obj(findingFields)).check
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

const duplicate = obj({ original: line, repeat: line, cause: text, fix: text })
export const isDuplicate = compile(duplicate).check
export const duplicateTool = {
  name: 'finish',
  description:
    'Identify only duplicate comments that describe the same cause and require the same fix. Use the one-based numbers supplied. Return an empty array if unsure.',
  parameters: obj({ duplicates: arr(duplicate) }),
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
      'Record every distinct problem at any severity on a changed line in this part. Do not repeat a saved problem for another scenario. Keep the message self-contained even with a suggestion.',
    parameters: obj({ findings: arr(finding) }),
  },
  {
    name: 'finish',
    description:
      'Finish this step. Leave out records until requested. For suspects, place is path:line and checked identifies the decisive line. For files, give each risk and how it was settled, test gaps, and text or structure issues.',
    parameters: obj({ suspects: opt(arr(suspect)), files: opt(arr(fileCheck)) }),
  },
] as const
