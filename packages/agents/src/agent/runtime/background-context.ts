import type { Message } from '@earendil-works/pi-ai'
import { BACKGROUND_CONTEXT } from '@earendil-works/chord/context'
import { CompactionTask, defineExtension, GenerationTask, hook } from '@earendil-works/pi-durable'
import type {
  ContextView,
  EntryId,
  Harness,
  SubmissionDraft,
  UserInput,
} from '@earendil-works/pi-durable'
import { currentRunInputs } from './inputs.ts'
import type { LocalDb } from '../local-db/local.ts'
import { continuationSources } from '../local-db/continuations.repository.ts'

// Pi persists input blocks across retries, but beforeRequest receives no entry IDs or entry data.
export function isolatedInput(
  draft: SubmissionDraft,
  scope: string = crypto.randomUUID(),
): SubmissionDraft {
  if (draft.type !== 'input') throw new TypeError('A fresh background session requires an input')
  const blocks =
    typeof draft.content === 'string'
      ? [{ type: 'text' as const, text: draft.content }]
      : draft.content
  const [first, ...rest] = blocks
  if (!first) throw new TypeError('A fresh background session requires content')
  const tagged = { ...first, kodamaScope: scope }
  return { ...draft, content: [tagged, ...rest] }
}

export function scopedInput(content: UserInput) {
  const first = typeof content === 'string' ? undefined : content[0]
  return first && 'kodamaScope' in first && typeof first.kodamaScope === 'string'
    ? first.kodamaScope
    : undefined
}

function backgroundScope(message: Message | undefined) {
  return message?.role === 'user' ? scopedInput(message.content) : undefined
}

export async function hasBackgroundInput(harness: Harness) {
  const entries = await currentRunInputs(harness, BACKGROUND_CONTEXT)
  return entries?.some((entry) => backgroundScope(entry.model?.[0]) !== undefined) ?? false
}

function isEntryId(value: number): value is EntryId {
  return Number.isSafeInteger(value) && value > 0
}

function retainedSource(message: Message) {
  const first =
    message.role === 'user' && typeof message.content !== 'string' ? message.content[0] : undefined
  return first && 'kodamaSource' in first && typeof first.kodamaSource === 'number'
    ? first.kodamaSource
    : undefined
}

export async function resumeInput(
  harness: Harness,
  draft: SubmissionDraft,
  source: number,
): Promise<SubmissionDraft> {
  if (!isEntryId(source)) throw new Error('Invalid continuation source entry')
  const parent = await harness.commit((tx) => tx.entry(source), BACKGROUND_CONTEXT)
  if (parent) {
    const scope = backgroundScope(parent.model?.[0])
    return scope === undefined ? draft : isolatedInput(draft, scope)
  }
  // A pruned parent must never turn a background continuation into an owner request.
  const root = await harness.root(BACKGROUND_CONTEXT)
  const view = await root.context(BACKGROUND_CONTEXT)
  return isolatedInput(
    draft,
    backgroundScope(view.messages.find((message) => retainedSource(message) === source)),
  )
}

function activeScope(messages: readonly Message[]) {
  return backgroundScope(messages.findLast((message) => message.role === 'user'))
}

function requestContext(messages: readonly Message[], active: string | undefined): Message[] {
  let scope: string | undefined
  const selected: Message[] = []
  for (const message of messages) {
    if (message.role === 'user') scope = backgroundScope(message)
    // System entries are incremental prompt and tool updates shared by all contexts.
    if (message.role !== 'system' && scope !== active) continue
    if (message.role === 'user' && scope && Array.isArray(message.content)) {
      const [first, ...rest] = message.content
      if (first && 'kodamaScope' in first) {
        const { kodamaScope: _, ...block } = first
        if ('kodamaSource' in block) {
          const { kodamaSource: _source, ...plain } = block
          selected.push({ ...message, content: [plain, ...rest] })
        } else selected.push({ ...message, content: [block, ...rest] })
        continue
      }
    }
    selected.push(message)
  }
  return selected
}

function retainContinuations(
  view: ContextView,
  cut: number,
  messages: readonly Message[],
  pending: Set<number>,
) {
  const keep = new Set<string>()
  const sources = new Map<Message, number>()
  for (const [i, entry] of view.entries.entries()) {
    for (const message of view.contributions[i] ?? []) {
      const scope = backgroundScope(message)
      if (!scope) continue
      const source = retainedSource(message) ?? entry.id
      sources.set(message, source)
      if (i >= cut || pending.has(source)) keep.add(scope)
    }
  }
  const before: Message[] = []
  let scope: string | undefined
  for (const message of messages) {
    if (message.role === 'user') scope = backgroundScope(message)
    if (!scope || !keep.has(scope) || message.role === 'system') continue
    if (message.role === 'user' && typeof message.content !== 'string') {
      const [first, ...rest] = message.content
      const source = sources.get(message)
      if (!first || source === undefined) throw new Error('Missing continuation source')
      const tagged = { ...first, kodamaSource: source }
      before.push({ ...message, content: [tagged, ...rest] })
    } else before.push(message)
  }
  // Pi can cut immediately before an assistant response, leaving its input in the compacted prefix.
  const after: Message[] = []
  if (scope && view.contributions[cut]?.[0]?.role === 'assistant') {
    const marker = { type: 'text' as const, text: '', kodamaScope: scope }
    after.push({ role: 'user', content: [marker], timestamp: 0 })
  }
  return { before, after }
}

export function backgroundContextExtension(
  harness: () => Promise<Harness>,
  local: () => Promise<LocalDb>,
) {
  return defineExtension({
    name: 'kodama-background-context',
    hooks: [
      hook(GenerationTask, {
        beforeRequest: ({ messages }) => ({
          messages: requestContext(messages, activeScope(messages)),
        }),
      }),
      hook(CompactionTask, {
        async beforeCompact({ reason }, _api, context) {
          if (reason === 'manual') return undefined
          // Pi checks the shared transcript threshold before applying beforeRequest.
          const root = await (await harness()).root(context)
          const view = await root.context(context)
          return activeScope(view.messages) ? { decline: true } : undefined
        },
        async beforeSummarize({ view, cut, messages }) {
          if (!messages.some(backgroundScope)) return undefined
          const pending = continuationSources(await local(), Date.now())
          return {
            messages: requestContext(messages, undefined),
            retained: retainContinuations(view, cut, messages, pending),
          }
        },
      }),
    ],
  })
}
