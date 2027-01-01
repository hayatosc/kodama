import { LiveDoc, ROOT_CONVERSATION_ID } from '@earendil-works/pi-durable'
import type { EntryId, EntryRecord, Harness } from '@earendil-works/pi-durable'
import { awaitWithContext, type Context } from '@earendil-works/chord/context'
import * as v from 'valibot'
import { attachedInput } from '../../../protocol/attachments.ts'
import { HandoffRewriteSchema } from '../../../events.ts'
import type { HandoffRewrite } from '../../../protocol.ts'
import { isRecord } from '../../../shared/record.ts'
import { MAX_FOLLOWUP_HOPS } from '../storage/scheduled-tasks.ts'

export function peerInput({ kind, data }: EntryRecord): boolean {
  return (
    kind === 'kodama.agent-message' ||
    (kind === 'kodama.event-message' && isRecord(data) && data.source === 'peer')
  )
}

export function delegatedRequest(entry: EntryRecord): boolean {
  const { kind, data } = entry
  if (!isRecord(data)) return false
  // Agent senders mark ordinary requests with null; omission exhausts the legacy budget.
  // Inbox peer events never carry scheduling provenance.
  return kind === 'kodama.agent-message'
    ? data.scheduledHop === null
    : peerInput(entry) && !('scheduledHop' in data)
}

/** The follow-up budget travels independently of the number of peer contacts. */
export function scheduledInputHop(entry: EntryRecord): number | undefined {
  const { kind, data } = entry
  const direct = kind === 'kodama.scheduled-message'
  if (!direct && (!peerInput(entry) || delegatedRequest(entry))) return undefined
  if (!direct && (!isRecord(data) || !('scheduledHop' in data))) return MAX_FOLLOWUP_HOPS
  const hop = isRecord(data) ? (direct ? data.hop : data.scheduledHop) : undefined
  if (typeof hop !== 'number' || !Number.isInteger(hop) || hop < 0 || hop > MAX_FOLLOWUP_HOPS)
    throw new Error('schedule_owner_required: invalid scheduled input provenance')
  return hop
}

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
