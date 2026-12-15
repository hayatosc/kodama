/** Read the durable input set owned by the active root execution, not transcript order. @module */
import { LiveDoc, ROOT_CONVERSATION_ID } from '@earendil-works/pi-durable'
import type { EntryId, EntryRecord, Harness } from '@earendil-works/pi-durable'
import { awaitWithContext, type Context } from '@earendil-works/chord/context'

/** Read host-admitted operator text from the existing immutable conversation entry. */
export function operatorInput(
  entry: EntryRecord,
): { content: string; createdAt: number } | undefined {
  if (entry.kind !== 'kodama.operator-message' || entry.model?.length !== 1) return undefined
  const message = entry.model[0]
  if (
    message?.role !== 'user' ||
    typeof message.content !== 'string' ||
    !Number.isFinite(message.timestamp)
  )
    return undefined
  return { content: message.content, createdAt: message.timestamp }
}

/**
 * Resolve every input of the current run, including steering admitted after it started.
 * Undefined means idle; missing active provenance fails closed rather than implying human input.
 * Call outside a commit: submission reads share the harness mutation line.
 */
export async function currentRunInputs(
  harness: Harness,
  context: Context,
): Promise<readonly EntryRecord[] | undefined> {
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
  return readInputEntries(harness, ids, context)
}

/** Re-open the exact root inputs, consulting the agent's archive only for pruned approvals. */
export async function readInputEntries(
  harness: Harness,
  ids: readonly EntryId[],
  context: Context,
  archivedEntry?: (id: EntryId) => Promise<EntryRecord | undefined>,
) {
  // Keep external archive reads off the harness mutation line.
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
