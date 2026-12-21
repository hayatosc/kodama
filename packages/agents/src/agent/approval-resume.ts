import type { Context } from '@earendil-works/chord/context'
import type { EntryId, EntryRecord, Harness, SubmissionDraft } from '@earendil-works/pi-durable'
import { resumeInput } from './runtime/background-context.ts'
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

// A peer decision must not match an identical call from the operator's conversation.
export const peerApprovalPrefix = 'peer:'

export function isPeerApproval(entry: EntryRecord) {
  const { data } = entry
  return (
    entry.kind === 'kodama.event-message' &&
    isApproval(data) &&
    'peer' in data &&
    data.peer === true
  )
}

function decisionIds(data: { approvalId: string }): string[] {
  if (!('decisions' in data) || !Array.isArray(data.decisions)) return [data.approvalId]
  return data.decisions.flatMap((item: unknown) =>
    item && typeof item === 'object' && 'approvalId' in item && typeof item.approvalId === 'string'
      ? [item.approvalId]
      : [],
  )
}

// Pi can append further operator steers before the retry. Keep those inputs and
// never fall back to another turn's decision when a mixed run is ineligible.
export function steeredApprovals(entries: readonly EntryRecord[] | undefined) {
  if (!entries || entries.length < 2) return undefined
  const owner = entries[0]
  const inputs: EntryRecord[] = []
  const notices: { entryId: EntryId; approvalId: string; ownerEntryId: EntryId }[] = []
  for (const entry of entries) {
    const { data } = entry
    if (entry.kind !== 'kodama.event-message' || !isApproval(data)) {
      inputs.push(entry)
      continue
    }
    if (
      !owner ||
      !operatorInput(owner) ||
      !('ownerEntryId' in data) ||
      data.ownerEntryId !== owner.id
    )
      return { inputs: entries, notices: [] }
    for (const approvalId of decisionIds(data))
      notices.push({ entryId: entry.id, approvalId, ownerEntryId: owner.id })
  }
  if (!notices.length) return undefined
  if (!inputs.every(operatorInput)) return { inputs: entries, notices: [] }
  return { inputs, notices }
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
  const peer = decision?.toolDigest?.startsWith(peerApprovalPrefix)
  if (!decision?.inputEntries) {
    if (peer) throw new Error('approval_inputs_unavailable')
    return draft
  }
  if (!peer && decision.state !== 'approved' && decision.state !== 'denied') return draft
  const source = inputIds(decision.inputEntries).at(-1)
  if (source === undefined) throw new Error('approval_inputs_unavailable')
  if (peer) {
    const marked = { ...draft, entry: { ...draft.entry, data: { ...data, peer: true } } }
    return resumeInput(harness, marked, source, local)
  }
  const entries = await currentRunInputs(harness, context)
  const sources = steeredApprovals(entries)?.inputs ?? entries
  const owner = sources?.length === 1 ? sources[0] : undefined
  if (!owner || !operatorInput(owner) || decision.inputEntries !== JSON.stringify([owner.id]))
    return resumeInput(harness, draft, source, local)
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
  const ids = decisionIds(data)
  return { approvalId: data.approvalId, entryId: entry.id, ...(ids.length > 1 && { ids }) }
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
  // Only the exact approved tool invocation gets a resume from the gate.
  if (!resume) return current
  if (approvalNotice(current)?.entryId !== resume.entryId) {
    const steered = steeredApprovals(current)
    const decision = steered?.notices.find((notice) => notice.entryId === resume.entryId)
    const owner = steered?.inputs[0]
    if (
      !steered ||
      !owner ||
      decision?.ownerEntryId !== owner.id ||
      JSON.stringify(steered.inputs.map((entry) => entry.id)) !== resume.inputEntries
    )
      throw new Error('approval_execution_changed')
    // Later steers guard against a changed execution, but did not request the mutation.
    return [owner]
  }
  return readInputEntries(harness, inputIds(resume.inputEntries), context, resume.archivedEntry)
}

function inputIds(serialized: string): EntryId[] {
  let ids: unknown
  try {
    ids = JSON.parse(serialized)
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
  return ids
}
