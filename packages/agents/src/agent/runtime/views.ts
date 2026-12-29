import { BACKGROUND_CONTEXT } from '@earendil-works/chord/context'
import {
  ROOT_CONVERSATION_ID,
  type Harness,
  type SubmissionRecord,
} from '@earendil-works/pi-durable'
import { withoutInterimText } from '../../lib/interim-text.ts'
import { attachedInput } from '../../attachments.ts'
import { readSnapshot, type SnapshotEvent } from './agent-events.ts'
import type {
  AgentSnapshot,
  SubmissionStatus,
  AgentMessage,
  AttentionItem,
} from '../../protocol.ts'
import type { LocalDb } from '../local-db/local.ts'
import { pendingContacts } from '../local-db/contacts.repository.ts'
import { pendingDeferredCalls } from '../local-db/deferred.repository.ts'

const context = BACKGROUND_CONTEXT

export async function snapshotOf(harness: Harness): Promise<AgentSnapshot> {
  return toAgentSnapshot(await readSnapshot(harness, context))
}

export async function submissionOf(
  harness: Harness,
  requestId: string,
): Promise<SubmissionStatus | undefined> {
  const submission = await harness.commit(
    (tx) => tx.submissionByRequest(ROOT_CONVERSATION_ID, requestId),
    context,
  )
  return submission === undefined ? undefined : toSubmissionStatus(requestId, submission)
}

export async function attentionOf(
  harness: Harness,
  db: LocalDb,
  now: number = Date.now(),
): Promise<AttentionItem[]> {
  const view = await readSnapshot(harness, context)
  const items: AttentionItem[] = []
  if (view.run || view.inbox.length > 0) {
    const timestamps = view.entries.flatMap((entry) =>
      (entry.model ?? []).map((message) => message.timestamp),
    )
    const partialAt = view.generation?.message?.timestamp
    if (partialAt !== undefined) timestamps.push(partialAt)
    items.push({
      source: 'execution',
      id: String(ROOT_CONVERSATION_ID),
      reason: view.generation?.retry
        ? 'model_retry_wait'
        : view.generation?.deferred
          ? 'model_deferred_wait'
          : view.tools.length > 0
            ? 'tool_execution'
            : view.run
              ? 'model_execution'
              : 'queued_input',
      lastProgressAt: timestamps.length ? Math.max(...timestamps) : null,
      actions: ['cancel'],
    })
  }
  for (const row of pendingContacts(db)) {
    items.push({
      source: 'contact',
      id: row.id,
      reason: row.state === 'dispatching' ? 'contact_delivery_wait' : 'contact_result_wait',
      lastProgressAt: row.createdAt,
      actions: [],
    })
  }
  for (const call of pendingDeferredCalls(db, now)) {
    items.push({
      source: 'approval',
      id: call.approvalId,
      reason: call.reason,
      lastProgressAt: call.createdAt,
      actions: ['approve', 'deny'],
      toolName: call.toolName,
    })
  }
  return items
}

type PiSnapshot = SnapshotEvent
type PiEntry = SnapshotEvent['entries'][number]
type PiModelMessage = PiEntry['model'] extends readonly (infer M)[] | undefined ? M : never

function messageText(content: Extract<PiModelMessage, { role: 'user' | 'assistant' }>['content']) {
  if (typeof content === 'string') return content
  const parts: readonly (typeof content)[number][] = content
  return withoutInterimText(parts)
    .filter((part) => part.type === 'text')
    .map((part) => part.text)
    .join('\n')
}

function toAgentSnapshot(snapshot: PiSnapshot): AgentSnapshot {
  const messages: AgentMessage[] = []
  for (const entry of snapshot.entries) {
    for (const message of entry.model ?? []) {
      if (message.role !== 'user' && message.role !== 'assistant') continue
      const input = message.role === 'user' ? attachedInput(message.content) : undefined
      messages.push({
        entryId: entry.id,
        role: message.role,
        ...(input ?? { text: messageText(message.content) }),
      })
    }
  }
  return { messages, busy: snapshot.run !== undefined || snapshot.inbox.length > 0 }
}

export function toSubmissionStatus(
  requestId: string,
  submission: SubmissionRecord,
): SubmissionStatus {
  const { id } = submission
  if (submission.status === 'done' && submission.type === 'input')
    return { id, requestId, status: 'done', answerEntryId: submission.answer }
  if (submission.status !== 'unanswered') return { id, requestId, status: submission.status }
  const { status, reason, detail, entry } = submission
  return {
    id,
    requestId,
    status,
    reason,
    ...(detail !== undefined && {
      detail: typeof detail === 'string' ? detail : JSON.stringify(detail),
    }),
    ...(entry !== undefined && { entryId: entry }),
  }
}
