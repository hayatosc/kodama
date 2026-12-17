import type { Context } from '@earendil-works/chord/context'
import type { EntryId, EntryRecord, Harness, SubmissionDraft } from '@earendil-works/pi-durable'
import { currentRunInputs, operatorInput, readInputEntries } from './runtime/inputs.ts'
import { getDeferredCall } from './local-db/deferred.repository.ts'
import type { LocalDb } from './local-db/local.ts'

function isApproval(data: unknown): data is { source: 'approval'; approvalId: string } {
  return (
    typeof data === 'object' &&
    data !== null &&
    'source' in data &&
    data.source === 'approval' &&
    'approvalId' in data &&
    typeof data.approvalId === 'string'
  )
}

// Pi appends steers to the live inputs. Only a host-stamped decision following
// its own operator entry is control data. Never strip peer or other mixed inputs.
export function steeredApprovals(inputs: readonly EntryRecord[] | undefined) {
  const owner = inputs?.[0]
  if (!inputs || inputs.length < 2 || !owner || !operatorInput(owner)) return undefined
  const approvalIds: string[] = []
  for (const entry of inputs.slice(1)) {
    const data = entry.data
    if (
      entry.kind !== 'kodama.event-message' ||
      !isApproval(data) ||
      !('ownerEntryId' in data) ||
      data.ownerEntryId !== owner.id
    )
      return undefined
    approvalIds.push(data.approvalId)
  }
  return { owner, approvalIds }
}

export async function routeApproval(
  local: LocalDb,
  harness: Harness,
  draft: SubmissionDraft,
  context: Context,
  now: number,
): Promise<SubmissionDraft> {
  if (draft.type !== 'input' || draft.entry?.kind !== 'kodama.event-message') return draft
  const data = draft.entry.data
  if (!isApproval(data)) return draft
  const decision = getDeferredCall(local, data.approvalId, now)
  if (decision?.state !== 'approved' || !decision.inputEntries) return draft
  const sources = await currentRunInputs(harness, context)
  const owner = sources?.length === 1 ? sources[0] : steeredApprovals(sources)?.owner
  if (!owner || !operatorInput(owner) || decision.inputEntries !== JSON.stringify([owner.id]))
    return draft
  return {
    ...draft,
    whenBusy: 'steer',
    entry: { ...draft.entry, data: { ...data, ownerEntryId: owner.id } },
  }
}

export function approvalNotice(inputs: readonly EntryRecord[] | undefined) {
  const entry = inputs?.[0]
  const data = entry?.data
  if (inputs?.length !== 1 || entry?.kind !== 'kodama.event-message' || !isApproval(data))
    return undefined
  return { approvalId: data.approvalId, entryId: entry.id }
}

export interface MutationResume {
  entryId: EntryId
  inputEntries: string
  archivedEntry?: (id: EntryId) => Promise<EntryRecord | undefined>
}

export async function mutationInputs(
  harness: Harness,
  context: Context,
  current: readonly EntryRecord[] | undefined,
  resume?: MutationResume,
) {
  if (!resume) {
    const steered = steeredApprovals(current)
    return steered ? [steered.owner] : current
  }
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
