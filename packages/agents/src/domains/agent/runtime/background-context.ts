import type { Message } from '@earendil-works/pi-ai'
import { retryAssistantCall } from '@earendil-works/pi-ai/utils/retry'
import { BACKGROUND_CONTEXT, type Context } from '@earendil-works/chord/context'
import {
  AgentDoc,
  CompactionEntry,
  CompactionTask,
  DEFAULT_COMPACTION_POLICY,
  defineExtension,
  GenerationTask,
  hook,
  ROOT_CONVERSATION_ID,
  type Cursor,
  type HookApi,
} from '@earendil-works/pi-durable'
import type {
  ContextView,
  EntryId,
  Harness,
  SubmissionDraft,
  UserInput,
} from '@earendil-works/pi-durable'
import { attachedInput } from '../../../protocol/attachments.ts'
import { attachmentListing } from './attachments.ts'
import { RETRY_POLICY } from './harness.ts'
import { currentRunInputs } from '../../../protocol/input-provenance.ts'
import type { LocalDb } from '../../object-storage/db.ts'
import { continuationSources } from '../../object-storage/chat.ts'
import {
  backgroundRetained,
  backgroundScopeForSource,
  deleteBackgroundRetainedBefore,
  saveBackgroundRetained,
  type BackgroundRetained,
} from '../../object-storage/background-retained.ts'

const SUMMARY_PREFIX =
  'The conversation history before this point was compacted into the following summary:\n\n<summary>\n'
const SUMMARY_SUFFIX = '\n</summary>'
const TOOL_RESULT_MAX_CHARS = 2000
const SUMMARIZATION_SYSTEM_PROMPT = `You are a context summarization assistant. Your task is to read a conversation between a user and an AI assistant, then produce a structured summary following the exact format specified.

Do NOT continue the conversation. Do NOT respond to any questions in the conversation. ONLY output the structured summary.`
const SUMMARIZATION_PROMPT = `The messages above are a conversation to summarize. Create a structured context checkpoint summary that another LLM will use to continue the work. If the conversation starts with an earlier summary, preserve its information and fold the newer messages into it.

Use this EXACT format:

## Goal
[What is the user trying to accomplish? Can be multiple items if the session covers different tasks.]

## Constraints & Preferences
- [Any constraints, preferences, or requirements mentioned by user]
- [Or "(none)" if none were mentioned]

## Progress
### Done
- [x] [Completed tasks/changes]

### In Progress
- [ ] [Current work]

### Blocked
- [Issues preventing progress, if any]

## Key Decisions
- **[Decision]**: [Brief rationale]

## Next Steps
1. [Ordered list of what should happen next]

## Critical Context
- [Any data, examples, or references needed to continue]
- [Or "(none)" if not applicable]

Keep each section concise. Preserve exact file paths, function names, and error messages.`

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
  local?: LocalDb,
): Promise<SubmissionDraft> {
  if (!isEntryId(source)) throw new Error('Invalid continuation source entry')
  const parent = await harness.commit((tx) => tx.entry(source), BACKGROUND_CONTEXT)
  if (parent) {
    const scope = backgroundScope(parent.model?.[0])
    return scope === undefined ? draft : isolatedInput(draft, scope)
  }
  // A pruned parent must never turn a background continuation into an owner request.
  const retainedScope =
    local === undefined
      ? undefined
      : backgroundScopeForSource(local, String(ROOT_CONVERSATION_ID), source)
  if (retainedScope !== undefined) return isolatedInput(draft, retainedScope)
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

function scopedMessageKey(message: Message, scope: string) {
  if (message.role !== 'user') return undefined
  const text =
    typeof message.content === 'string'
      ? message.content
      : message.content
          .filter((block) => block.type === 'text')
          .map((block) => block.text)
          .join('\n')
  return `${scope}:${message.timestamp}:${text}`
}

function retainContinuations(
  view: ContextView,
  cut: number,
  messages: readonly Message[],
  pending: Set<number>,
) {
  const keep = new Set<string>()
  const sources = new Map<string, number>()
  for (const [i, entry] of view.entries.entries()) {
    for (const message of view.contributions[i] ?? []) {
      const scope = backgroundScope(message)
      if (!scope) continue
      const source = retainedSource(message) ?? entry.id
      const key = scopedMessageKey(message, scope)
      if (key !== undefined) sources.set(key, source)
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
      const source = sources.get(scopedMessageKey(message, scope) ?? '')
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

function messageText(message: Message) {
  if (message.role !== 'user') return ''
  if (typeof message.content === 'string') return message.content
  return message.content
    .filter((block) => block.type === 'text')
    .map((block) => block.text)
    .join('\n')
}

function injectRetained(messages: readonly Message[], retained: BackgroundRetained) {
  const index = messages.findIndex(
    (message) => message.role === 'user' && messageText(message).startsWith(SUMMARY_PREFIX),
  )
  const summary = messages[index]
  if (index < 0 || summary === undefined) return messages
  return [
    ...messages.slice(0, index),
    ...retained.before,
    summary,
    ...retained.after,
    ...messages.slice(index + 1),
  ]
}

function truncate(text: string, maxChars: number) {
  if (text.length <= maxChars) return text
  return `${text.slice(0, maxChars)}\n\n[... ${text.length - maxChars} more characters truncated]`
}

function contentText(content: unknown) {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  return content
    .flatMap((block) =>
      block && typeof block === 'object' && block.type === 'text' && typeof block.text === 'string'
        ? [block.text]
        : [],
    )
    .join('\n')
}

function serializeConversation(messages: readonly Message[]) {
  const parts: string[] = []
  for (const message of messages) {
    if (message.role === 'user') {
      const input = attachedInput(message.content)
      const text = input
        ? [input.text, attachmentListing(input.attachments)].filter(Boolean).join('\n')
        : contentText(message.content)
      if (text.length > 0) parts.push(`[User]: ${text}`)
    } else if (message.role === 'assistant') {
      const text = message.content.flatMap((content) =>
        content.type === 'text' ? [content.text] : [],
      )
      const calls = message.content.flatMap((content) =>
        content.type === 'toolCall'
          ? [
              `${content.name}(${Object.entries(content.arguments)
                .map(([key, value]) => `${key}=${JSON.stringify(value)}`)
                .join(', ')})`,
            ]
          : [],
      )
      if (text.length > 0) parts.push(`[Assistant]: ${text.join('\n')}`)
      if (calls.length > 0) parts.push(`[Assistant tool calls]: ${calls.join('; ')}`)
    } else if (message.role === 'toolResult') {
      const text = contentText(message.content)
      if (text.length > 0) parts.push(`[Tool result]: ${truncate(text, TOOL_RESULT_MAX_CHARS)}`)
    }
  }
  return parts.join('\n\n')
}

function summaryPrompt(messages: readonly Message[], instructions: string | undefined) {
  const focus = instructions === undefined ? '' : `\n\nAdditional focus: ${instructions}`
  return `<conversation>\n${serializeConversation(messages)}\n</conversation>\n\n${SUMMARIZATION_PROMPT}${focus}`
}

async function summarizeWithoutBackground(
  source: readonly Message[],
  instructions: string | undefined,
  api: HookApi,
  context: Context,
) {
  const agent = await api.snapshot(AgentDoc, api.conversationId, context)
  const ref = agent?.model
  const model = ref === undefined ? undefined : api.models.getModel(ref.provider, ref.modelId)
  if (ref === undefined || model === undefined)
    throw new Error(
      ref === undefined
        ? 'No model is configured'
        : `Model ${ref.provider}/${ref.modelId} is not available`,
    )
  const now = api.now()
  const requestMessages: Message[] = [
    { role: 'system', content: SUMMARIZATION_SYSTEM_PROMPT, timestamp: now },
    {
      role: 'user',
      content: [{ type: 'text', text: summaryPrompt(source, instructions) }],
      timestamp: now,
    },
  ]
  const reserveTokens = DEFAULT_COMPACTION_POLICY.reserveTokens
  const maxTokens = Math.min(
    Math.floor(0.8 * reserveTokens),
    model.maxTokens > 0 ? model.maxTokens : Number.POSITIVE_INFINITY,
  )
  const thinkingLevel = agent?.thinkingLevel ?? 'off'
  const message = await retryAssistantCall(
    () =>
      api.models.completeSimple(
        model,
        { messages: requestMessages },
        {
          cacheRetention: 'none',
          maxTokens,
          timeoutMs: 300_000,
          signal: context.abortSignal,
          ...(thinkingLevel === 'off' ? {} : { reasoning: thinkingLevel }),
        },
      ),
    { ...RETRY_POLICY, maxRetries: Math.min(3, RETRY_POLICY.maxRetries) },
    context.abortSignal,
  )
  const text = message.content
    .flatMap((content) => (content.type === 'text' ? [content.text] : []))
    .join('\n')
    .trim()
  if (
    message.stopReason !== 'stop' ||
    message.content.some((content) => content.type === 'toolCall') ||
    text.length === 0
  ) {
    throw new Error(
      message.stopReason === 'error'
        ? `Summarization failed: ${message.errorMessage ?? message.stopReason}`
        : 'Summarization produced no valid summary',
    )
  }
  return text
}

async function latestCompaction(
  api: HookApi,
  context: Context,
): Promise<{ head: number; summary: string | undefined } | undefined> {
  let cursor: Cursor | undefined
  for (;;) {
    const page = await api.entries({ order: 'descending' }, 256, cursor, context)
    for (const entry of page.items) {
      if (entry.kind !== CompactionEntry.kind || entry.head === undefined) continue
      const message = entry.model?.[0]
      const text = message?.role === 'user' ? messageText(message) : ''
      const summary =
        text.startsWith(SUMMARY_PREFIX) && text.endsWith(SUMMARY_SUFFIX)
          ? text.slice(SUMMARY_PREFIX.length, -SUMMARY_SUFFIX.length)
          : undefined
      return { head: Number(entry.head), summary }
    }
    if (page.next === undefined) return undefined
    cursor = page.next
  }
}

export function backgroundContextExtension(
  harness: () => Promise<Harness>,
  local: () => Promise<LocalDb>,
) {
  return defineExtension({
    name: 'kodama-background-context',
    hooks: [
      hook(GenerationTask, {
        beforeRequest: async ({ messages }, api, context) => {
          const active = activeScope(messages)
          if (active === undefined) return { messages: requestContext(messages, active) }
          const db = await local()
          const conversationId = String(api.conversationId)
          const compaction = await latestCompaction(api, context)
          if (compaction === undefined) return { messages: requestContext(messages, active) }
          deleteBackgroundRetainedBefore(db, conversationId, compaction.head)
          const stored = backgroundRetained(db, conversationId, compaction.head)
          const retained =
            stored !== undefined && stored.summary === compaction.summary ? stored : undefined
          if (stored !== undefined && retained === undefined)
            deleteBackgroundRetainedBefore(db, conversationId, compaction.head + 1)
          return {
            messages: requestContext(
              retained === undefined ? messages : injectRetained(messages, retained),
              active,
            ),
          }
        },
      }),
      hook(CompactionTask, {
        async beforeCompact(compaction, api, context) {
          if (compaction.reason !== 'manual') {
            // Pi checks the shared transcript threshold before applying beforeRequest.
            const view = await (await (await harness()).root(context)).context(context)
            if (activeScope(view.messages)) return { kind: 'decline' as const }
          }
          const db = await local()
          const conversationId = String(api.conversationId)
          const previous = await latestCompaction(api, context)
          const stored = previous && backgroundRetained(db, conversationId, previous.head)
          const source = requestContext(compaction.messages, undefined)
          const priorFiles =
            stored && stored.summary === previous?.summary ? stored.attachments : []
          const files = new Map(priorFiles.map((file) => [file.artifactId, file]))
          for (const message of source) {
            if (message.role !== 'user') continue
            for (const file of attachedInput(message.content)?.attachments ?? [])
              files.set(file.artifactId, file)
          }
          let retained: Pick<BackgroundRetained, 'before' | 'after'> = { before: [], after: [] }
          if (compaction.messages.some((message) => backgroundScope(message) !== undefined)) {
            const view = await (await (await harness()).root(context)).context(context)
            const cut = view.entries.findIndex((entry) => entry.id === compaction.firstKept)
            if (cut < 0) return { kind: 'decline' as const }
            retained = retainContinuations(
              view,
              cut,
              compaction.messages,
              continuationSources(db, Date.now()),
            )
          } else if (!files.size) return undefined
          const text = await summarizeWithoutBackground(
            source,
            compaction.instructions,
            api,
            context,
          )
          const attachments = [...files.values()]
          let summary = text
          if (attachments.length) {
            const listing = attachmentListing(attachments)
            if (priorFiles.length) summary = summary.replaceAll(attachmentListing(priorFiles), '')
            summary = [summary.replaceAll(listing, '').trim(), listing].filter(Boolean).join('\n\n')
          }
          deleteBackgroundRetainedBefore(db, conversationId, previous?.head ?? 0)
          saveBackgroundRetained(
            db,
            conversationId,
            { head: Number(compaction.firstKept), summary, attachments, ...retained },
            Date.now(),
          )
          return { kind: 'summary' as const, summary }
        },
      }),
    ],
  })
}
