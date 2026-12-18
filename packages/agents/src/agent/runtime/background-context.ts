import type { Message } from '@earendil-works/pi-ai'
import { BACKGROUND_CONTEXT } from '@earendil-works/chord/context'
import { CompactionTask, defineExtension, GenerationTask, hook } from '@earendil-works/pi-durable'
import type { EntryId, Harness, SubmissionDraft } from '@earendil-works/pi-durable'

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

function isEntryId(value: number): value is EntryId {
  return Number.isSafeInteger(value) && value > 0
}

export async function resumeInput(
  harness: Harness,
  draft: SubmissionDraft,
  source: number,
): Promise<SubmissionDraft> {
  if (!isEntryId(source)) throw new Error('Invalid continuation source entry')
  const parent = await harness.commit((tx) => tx.entry(source), BACKGROUND_CONTEXT)
  // A pruned parent must never turn a background continuation into an owner request.
  if (!parent) return isolatedInput(draft)
  const scope = backgroundScope(parent.model?.[0])
  return scope === undefined ? draft : isolatedInput(draft, scope)
}

function backgroundScope(message: Message | undefined): string | undefined {
  if (message?.role !== 'user' || typeof message.content === 'string') return undefined
  const first = message.content[0]
  return first && 'kodamaScope' in first && typeof first.kodamaScope === 'string'
    ? first.kodamaScope
    : undefined
}

function activeScope(messages: readonly Message[]) {
  return backgroundScope(messages.findLast((message) => message.role === 'user'))
}

function requestContext(messages: readonly Message[]): Message[] {
  const active = activeScope(messages)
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
        selected.push({ ...message, content: [block, ...rest] })
        continue
      }
    }
    selected.push(message)
  }
  return selected
}

export function backgroundContextExtension(harness: () => Promise<Harness>) {
  return defineExtension({
    name: 'kodama-background-context',
    hooks: [
      hook(GenerationTask, {
        beforeRequest: ({ messages }) => ({ messages: requestContext(messages) }),
      }),
      hook(CompactionTask, {
        async beforeCompact({ reason }, _api, context) {
          if (reason === 'manual') return undefined
          // Pi checks the shared transcript threshold before applying beforeRequest.
          const root = await (await harness()).root(context)
          const view = await root.context(context)
          return activeScope(view.messages) ? { decline: true } : undefined
        },
      }),
    ],
  })
}
