import { LiveDoc, ROOT_CONVERSATION_ID } from '@earendil-works/pi-durable'
import type { EntryId, EntryRecord, Harness } from '@earendil-works/pi-durable'
import { awaitWithContext, type Context } from '@earendil-works/chord/context'
import * as v from 'valibot'
import { attachedInput } from '../../attachments.ts'
import { HandoffRewriteSchema } from '../../events.ts'
import type { HandoffRewrite } from '../../protocol.ts'

export function operatorInput(
  entry: EntryRecord,
):
  | { content: string; createdAt: number; requestId?: string; handoffRewrite?: HandoffRewrite }
  | undefined {
  if (entry.kind !== 'kodama.operator-message' || entry.model?.length !== 1) return undefined
  const message = entry.model[0]
  if (message?.role !== 'user' || !Number.isFinite(message.timestamp)) return undefined
  const content =
    typeof message.content === 'string' ? message.content : attachedInput(message.content)?.text
  const data = entry.data
  const requestId =
    typeof data === 'object' &&
    data !== null &&
    'requestId' in data &&
    typeof data.requestId === 'string'
      ? data.requestId
      : undefined
  const handoffRewrite =
    typeof data === 'object' && data !== null && 'handoffRewrite' in data
      ? v.parse(HandoffRewriteSchema, data.handoffRewrite)
      : undefined
  return content === undefined
    ? undefined
    : {
        content,
        createdAt: message.timestamp,
        ...(requestId === undefined ? {} : { requestId }),
        ...(handoffRewrite && { handoffRewrite }),
      }
}

export async function currentRunInputs(
  harness: Harness,
  context: Context,
): Promise<readonly EntryRecord[] | undefined> {
  return (await currentRunProvenance(harness, context))?.entries
}

/** Keep correlation IDs and permission inputs on the same snapshot, even during steering. */
export async function currentRunProvenance(harness: Harness, context: Context) {
  const live = await harness.snapshot(LiveDoc, ROOT_CONVERSATION_ID, context)
  if (!live?.run) return undefined
  if (live.run.inputs.length === 0) throw new Error('Execution has no input provenance')
  const ids: EntryId[] = []
  for (const id of live.run.inputs) {
    const submission = await harness.submission(id, context)
    const status = await submission?.status(context)
    if (status?.type !== 'input' || status.entry === undefined)
      throw new Error('Execution input provenance is unavailable')
    ids.push(status.entry)
  }
  return { submissionIds: live.run.inputs, entries: await readInputEntries(harness, ids, context) }
}

const PAGE = 200

/** The tools whose results the model has already read since the entry. */
export async function toolsUsedSince(
  harness: Harness,
  entry: EntryId,
  context: Context,
): Promise<string[] | undefined> {
  const page = await harness.commit(
    (tx) =>
      tx.scanEntries(
        { conversationId: ROOT_CONVERSATION_ID, minEntryId: entry, order: 'ascending' },
        PAGE,
      ),
    context,
  )
  if (page.next !== undefined) return undefined
  return page.items.flatMap(({ model }) =>
    (model ?? []).flatMap((message) => (message.role === 'toolResult' ? message.toolName : [])),
  )
}

export async function readInputEntries(
  harness: Harness,
  ids: readonly EntryId[],
  context: Context,
  archivedEntry?: (id: EntryId) => Promise<EntryRecord | undefined>,
) {
  const local = await harness.commit(async (tx) => {
    const rows = []
    for (const id of ids) rows.push({ id, entry: await tx.entry(id) })
    return rows
  }, context)
  const inputs = []
  for (const { id, entry } of local) {
    let input = entry
    if (!input && archivedEntry) {
      context.abortSignal?.throwIfAborted()
      input = await awaitWithContext(archivedEntry(id), context)
    }
    if (!input || input.id !== id || input.conversationId !== ROOT_CONVERSATION_ID)
      throw new Error('Execution input entry is unavailable')
    inputs.push(input)
  }
  return inputs
}

type LiveRun = { taskId: unknown; inputs: readonly unknown[] }
type LiveCalls = Record<'tools' | 'nestedTools', readonly { taskId?: unknown; status: string }[]>
type Live = Partial<LiveCalls> & { run?: LiveRun | undefined }

export function isCallRunning(live: Live, taskId: unknown): boolean {
  return [...(live.tools ?? []), ...(live.nestedTools ?? [])].some(
    (tool) => tool.taskId === taskId && tool.status === 'running',
  )
}

/** Whether `run` still holds the same inputs and its call has not ended. */
export function isSameExecution(current: Live, run: LiveRun, taskId: unknown): boolean {
  return (
    current.run !== undefined &&
    current.run.taskId === run.taskId &&
    JSON.stringify(current.run.inputs) === JSON.stringify(run.inputs) &&
    isCallRunning(current, taskId)
  )
}
