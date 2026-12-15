/** Trusted approval notices retain the original input scope only for the reviewed mutation. @module */
import type { Context } from '@earendil-works/chord/context'
import type { EntryId, EntryRecord, Harness } from '@earendil-works/pi-durable'
import { readInputEntries } from './runtime/inputs.ts'

/** Identify a single host-stamped resume, never model text or a mixed-origin run. */
export function approvalNotice(inputs: readonly EntryRecord[] | undefined) {
  const entry = inputs?.[0]
  const data = entry?.data
  if (
    inputs?.length !== 1 ||
    entry?.kind !== 'kodama.event-message' ||
    !data ||
    typeof data !== 'object' ||
    !('source' in data) ||
    data.source !== 'approval' ||
    !('approvalId' in data) ||
    typeof data.approvalId !== 'string'
  )
    return undefined
  return { approvalId: data.approvalId, entryId: entry.id }
}

/** The permission wrapper passes this capability only to the exact matched invocation. */
export interface MutationResume {
  entryId: EntryId
  inputEntries: string
  archivedEntry?: (id: EntryId) => Promise<EntryRecord | undefined>
}

/** Use the original adopted entries, without promoting events or resetting hop limits. */
export async function mutationInputs(
  harness: Harness,
  context: Context,
  current: readonly EntryRecord[] | undefined,
  resume?: MutationResume,
) {
  if (!resume) return current
  if (approvalNotice(current)?.entryId !== resume.entryId)
    throw new Error('approval_execution_changed')
  let ids: unknown
  try {
    ids = JSON.parse(resume.inputEntries)
  } catch {
    throw new Error('approval_inputs_unavailable')
  }
  if (
    !Array.isArray(ids) ||
    !ids.length ||
    !ids.every(
      (id: unknown): id is EntryId => typeof id === 'number' && Number.isSafeInteger(id) && id >= 0,
    )
  )
    throw new Error('approval_inputs_unavailable')
  return readInputEntries(harness, ids, context, resume.archivedEntry)
}
