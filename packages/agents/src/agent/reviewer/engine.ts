import type { AssistantMessage, Message, ToolCall } from '@earendil-works/pi-ai'
import { sha256Hex } from '../../lib/hash.ts'
import { isRecord } from '../../lib/record.ts'
import type {
  ReviewComment,
  ReviewLookup,
  ReviewLookupResult,
  ReviewPatch,
  ReviewTurnRequest,
} from '../../protocol.ts'
import { reviewParts, type ReviewPart } from './diff.ts'
import { followUpPrompt, initialPrompt, listed, systemPrompt } from './prompts.ts'
import { isReviewSuggestion } from './suggestion.ts'
import { isFileCheck, isFinding, isSuspect, tools, validLookup } from './tools.ts'

type Phase = 'initial' | 'trace' | 'sweep'
type Finding = Omit<ReviewComment, 'id'>
type ToolResult = Pick<ReviewLookupResult, 'text' | 'isError'> & { finished?: boolean }

interface ReviewOptions {
  base: string
  head: string
  files: ReviewPatch[]
  ci: string
  complete: (
    request: Omit<ReviewTurnRequest, 'provider' | 'modelId'>,
    lane: string,
  ) => Promise<AssistantMessage>
  progress: (phase: Phase) => Promise<void>
  lookup: (
    name: ReviewLookup['name'],
    args: ReviewLookup['args'],
    lane: string,
  ) => Promise<ReviewLookupResult>
}

const user = (content: string): Message => ({ role: 'user', content, timestamp: Date.now() })
const invalid = (text: string) => ({ text, isError: true })

type Files = Map<string, ReviewPart['files'][number]>

function parseFinding(entry: unknown, files: Files): Finding | undefined {
  if (!isRecord(entry)) return
  const { suggestion, ...item } = entry
  if (!isFinding(item)) return
  const file = files.get(item.path)
  if (!file?.lines[item.side].has(item.line)) return
  const finding: Finding = { ...item, message: item.message.trim() }
  if (isReviewSuggestion(item.side, suggestion) && suggestion !== file.lines.RIGHT.get(item.line))
    finding.suggestion = suggestion
  return finding
}

function record(items: unknown, files: Files, findings: Finding[]) {
  if (!Array.isArray(items) || !items.length) return invalid('Expected a nonempty findings array.')
  const rejected = []
  for (const [index, item] of items.entries()) {
    const finding = parseFinding(item, files)
    if (finding) findings.push(finding)
    else rejected.push(index + 1)
  }
  const saved = `Recorded ${items.length - rejected.length}.`
  if (rejected.length)
    return invalid(
      `${saved} Not recorded (1-based): ${rejected.join(', ')}. Resubmit only those entries with a changed path, line and side in this part, a severity and a nonempty message.`,
    )
  return { text: saved }
}

interface Inspection {
  part: ReviewPart
  phase: Phase
  lane: string
  complete: ReviewOptions['complete']
  lookup: ReviewOptions['lookup']
  history?: Message[]
  prompt: string
}

function coverage({ part, phase, lane, lookup }: Inspection) {
  const files = new Map(part.files.map((file) => [file.path, file]))
  const required = part.files.filter((file) => file.hunks.length)
  const unread = new Set(
    required.filter((file) => file.modified && file.hunks.some(({ RIGHT }) => RIGHT[0] > 0)),
  )
  const checked = new Set<string>()
  const findings: Finding[] = []

  function finish(args: Record<string, unknown>) {
    if (phase === 'initial') {
      if (unread.size)
        return `You have not opened these files at their changed lines:\n${listed([...unread].map((f) => `${f.path}:${f.hunks[0]?.RIGHT.join('-')}`))}\nRead them at the head with the code around the change, report the problems you find, then call finish again.`
    } else if (phase === 'trace') {
      if (Array.isArray(args.suspects)) {
        for (const suspect of args.suspects) {
          if (!isSuspect(suspect)) continue
          const { place, failure, checked: evidence, outcome } = suspect
          if (outcome === 'prevented' && (failure.trim() === '-' || evidence.trim() === '-'))
            continue
          checked.add(JSON.stringify([place.trim(), failure.trim(), evidence.trim(), outcome]))
        }
      }
      if (checked.size < part.minimum)
        return `The suspects record has ${checked.size} distinct complete entries; at least ${part.minimum} are needed. Think of further, different ways it fails, settle each in the code, report the real ones, then call finish with the additional entries.`
    } else {
      if (Array.isArray(args.files)) {
        for (const entry of args.files) {
          if (isFileCheck(entry) && files.has(entry.file)) checked.add(entry.file)
        }
      }
      const missing = required.filter((f) => !checked.has(f.path))
      if (missing.length)
        return `The files record has no complete entry for these changed files:\n${listed(missing.map((f) => f.path))}\nExamine them, report what you find, then call finish with risks, untested and text_and_structure for these files.`
    }
  }

  async function execute(call: ToolCall, canFinish: boolean): Promise<ToolResult> {
    const args = call.arguments
    const tool = tools.find((tool) => tool.name === call.name)
    if (!tool) throw new Error(`Incomplete ${phase} review: unsupported tool`)
    if (
      call.argumentsError !== undefined ||
      !isRecord(args) ||
      (tool.name === 'report' && Object.keys(args).some((key) => key !== 'findings')) ||
      (tool.name === 'finish' &&
        Object.keys(args).some((key) => key !== 'suspects' && key !== 'files'))
    )
      return invalid(
        'Invalid arguments. Use the declared fields only. Send findings through report.',
      )
    if (tool.name === 'report') return record(args.findings, files, findings)
    if (tool.name === 'finish') {
      if (!canFinish) return invalid('Call finish last, after correcting any rejected reports.')
      const missing = finish(args)
      return missing ? invalid(missing) : { text: 'Review step complete.', finished: true }
    }
    if (!validLookup(tool.name, args))
      return invalid(
        'Invalid lookup arguments. Use the declared fields and repository-relative paths only.',
      )
    const { text, isError, headPath, start, end } = await lookup(tool.name, args, lane)
    if (
      tool.name === 'read' &&
      !args.before &&
      !args.diff &&
      !isError &&
      headPath &&
      start !== undefined &&
      end !== undefined
    ) {
      const file = files.get(headPath)
      if (file?.hunks.some(({ RIGHT: [a, b] }) => start <= b && end >= a)) unread.delete(file)
    }
    return { text, isError }
  }
  return { findings, execute }
}

async function inspect(inspection: Inspection) {
  const { complete, phase, history = [], prompt, lane } = inspection
  const messages = [...history, user(prompt)]
  const { findings, execute } = coverage(inspection)
  let reminders = 0,
    refusals = 0
  for (let turn = 0; turn < 100; turn++) {
    const request = { systemPrompt, messages: [...messages], tools: [...tools] }
    // Leave room for model settings under the review-turn service's 4 MiB limit.
    if (
      messages.length > 512 ||
      new TextEncoder().encode(JSON.stringify(request)).byteLength > 4_000_000
    )
      break
    const answer = await complete(request, lane)
    if (!['toolUse', 'stop', 'length'].includes(answer.stopReason))
      throw new Error(`Incomplete ${phase} review: model stopped`)
    messages.push(answer)
    const calls = answer.content.filter((item) => item.type === 'toolCall')
    if (!calls.length) {
      if (++reminders > 5) break
      messages.push(
        user(
          'This step is not finished. Record every problem with the report tool, then call finish. Do not write the findings as text.',
        ),
      )
      continue
    }
    let rejected = false
    for (const [i, call] of calls.entries()) {
      const result = await execute(
        call,
        !rejected && i === calls.length - 1 && answer.stopReason !== 'length',
      )
      messages.push({
        role: 'toolResult',
        toolCallId: call.id,
        toolName: call.name,
        content: [{ type: 'text', text: result.text }],
        isError: !!result.isError,
        timestamp: Date.now(),
      })
      if (result.finished) return { findings, messages }
      if (call.name === 'report' && result.isError) rejected = true
      if (call.name === 'finish' && ++refusals > 2)
        throw new Error(`Incomplete ${phase} review: missing coverage`)
    }
  }
  throw new Error(`Incomplete ${phase} review: conversation limit`)
}

async function together<T>(tasks: Promise<T>[]): Promise<T[]> {
  const results = await Promise.allSettled(tasks)
  return results.map((result) => {
    if (result.status === 'rejected') throw result.reason
    return result.value
  })
}

async function report(base: string, head: string, items: Finding[]): Promise<ReviewComment[]> {
  const unique = new Map<string, ReviewComment>()
  const levels = { low: 1, medium: 2, high: 3 }
  for (const item of items) {
    const { path, line, side, message } = item
    const id = await sha256Hex(JSON.stringify([base, head, path, line, side, message]))
    const previous = unique.get(id)
    if (!previous) unique.set(id, { id, ...item })
    else {
      if (levels[item.severity] > levels[previous.severity]) previous.severity = item.severity
      if (item.suggestion) previous.suggestion ??= item.suggestion
    }
  }
  return [...unique.values()]
}

export async function runReview({
  base,
  head,
  files,
  complete,
  lookup,
  progress,
  ci,
}: ReviewOptions): Promise<ReviewComment[]> {
  if (
    ![base, head].every(
      (rev) => typeof rev === 'string' && /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(rev),
    )
  )
    throw new Error('Expected full commit IDs')
  const parts = reviewParts(files)
  const largest = parts.toSorted((a, b) => b.size - a.size)[0]
  await progress('initial')
  let tracing: Promise<void> | undefined, sweeping: Promise<void> | undefined
  async function reviewPart(part: ReviewPart, index: number) {
    const first = await inspect({
      complete,
      lookup,
      lane: `${index}:initial`,
      part,
      phase: 'initial',
      prompt: initialPrompt(parts, part, ci),
    })
    const phases: ('trace' | 'sweep')[] =
      part === largest ? ['trace', 'sweep', 'trace'] : ['trace', 'sweep']
    const branches = await together(
      phases.map(async (phase, branch) => {
        tracing ??= progress('trace')
        await tracing
        if (phase === 'sweep') {
          sweeping ??= progress('sweep')
          await sweeping
        }
        return inspect({
          complete,
          lookup,
          lane: `${index}:${branch}`,
          part,
          phase,
          history: first.messages,
          prompt: followUpPrompt(part, phase, first.findings),
        })
      }),
    )
    return {
      findings: first.findings.concat(...branches.slice(0, 2).map((branch) => branch.findings)),
      extra: branches[2]?.findings ?? [],
    }
  }
  const results = []
  for (let i = 0; i < parts.length; i += 3)
    results.push(
      ...(await together(parts.slice(i, i + 3).map((part, j) => reviewPart(part, i + j)))),
    )
  return report(base, head, [
    ...results.flatMap((r) => r.findings),
    ...results.flatMap((r) => r.extra),
  ])
}
