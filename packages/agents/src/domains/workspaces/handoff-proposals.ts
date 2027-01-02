import type {
  HandoffDestination,
  HandoffDismissRequest,
  HandoffProposalInput,
  HandoffUpdateRequest,
  HandoffView,
} from '../../protocol.ts'
import type { ManagementDb } from '../registry/db.ts'
import type { ManagementCall } from '../registry/call.ts'
import { activeMainAgent } from '../registry/main-agent.ts'
import { findWorkspaceById } from '../registry/workspace.ts'
import {
  getHandoff,
  insertHandoff,
  listHandoffsBySource,
  listHandoffsBySourceRequests,
  updateHandoff,
  type HandoffRecord,
} from '../registry/handoff.ts'
import {
  handoffKey,
  revalidateNewWorkspace,
  sameProposal,
  validatedCandidates,
  viewOf,
  type HandoffAuthority,
} from './handoff-shared.ts'

export async function proposeHandoff(
  call: ManagementCall,
  authority: HandoffAuthority,
  input: HandoffProposalInput,
): Promise<HandoffView> {
  const active = await activeMainAgent(call.db, authority.mainAgentId, call.now)
  if (active === undefined || active.generation !== authority.mainGeneration) {
    throw new Error('handoff_authority_lost')
  }
  const key = handoffKey(authority)
  const rewrite = authority.rewrite
  if (rewrite) {
    const previous = await getHandoff(call.db, rewrite.handoffKey)
    if (
      !previous ||
      previous.mainAgentId !== authority.mainAgentId ||
      previous.mainGeneration !== authority.mainGeneration ||
      previous.sourceAgentId !== authority.sourceAgentId ||
      previous.action !== 'send' ||
      input.action !== 'send' ||
      previous.handoffKey === key
    )
      throw new Error('handoff_conflict')
    const selected = rewrite.selectedWorkspaceId
    if (
      previous.newWorkspace
        ? selected !== undefined
        : !selected || !previous.candidateWorkspaceIds.includes(selected)
    )
      throw new TypeError('handoff_destination_required')
    const replacement: HandoffRecord = {
      ...previous,
      handoffKey: key,
      sourceRequestId: authority.sourceRequestId,
      sourceSubmissionIds: authority.sourceSubmissionIds,
      ...(selected && { selectedWorkspaceId: selected }),
      requestText: input.requestText,
      revision: 1,
      createdAt: call.now,
      updatedAt: call.now,
    }
    if (input.summary !== undefined) {
      const summary = input.summary.trim()
      if (summary) replacement.summary = summary
      else delete replacement.summary
    }
    const existing = await getHandoff(call.db, key)
    if (existing && sameProposal(existing, replacement)) return viewOf(existing)
    if (existing || previous.state !== 'proposed' || previous.revision !== rewrite.expectedRevision)
      throw new Error('handoff_conflict')
    if (selected) await validatedCandidates(call, [selected])
    if (!(await insertHandoff(call.db, replacement, previous))) throw new Error('handoff_conflict')
    return viewOf(replacement)
  }
  if (
    input.newWorkspace !== undefined &&
    ((input.workspaceIds?.length ?? 0) > 0 || input.selectedWorkspaceId !== undefined)
  ) {
    throw new TypeError('handoff_destination_required')
  }
  const candidateIds = [...(input.workspaceIds ?? [])]
  if (
    input.selectedWorkspaceId !== undefined &&
    !candidateIds.includes(input.selectedWorkspaceId)
  ) {
    candidateIds.push(input.selectedWorkspaceId)
  }
  if (input.newWorkspace === undefined && (candidateIds.length < 1 || candidateIds.length > 5)) {
    throw new TypeError('handoff_destination_required')
  }
  const newWorkspace =
    input.newWorkspace === undefined
      ? undefined
      : await revalidateNewWorkspace(
          call.db,
          {
            name: input.newWorkspace.name,
            ...(input.newWorkspace.instructions === undefined
              ? {}
              : { instructions: input.newWorkspace.instructions }),
            memberIds: input.newWorkspace.memberIds ?? [authority.mainAgentId],
          },
          authority.mainAgentId,
          true,
        )
  const summary = input.summary?.trim() || undefined
  const record: HandoffRecord = {
    handoffKey: key,
    state: 'proposed',
    action: input.action,
    sourceAgentId: authority.sourceAgentId,
    sourceRequestId: authority.sourceRequestId,
    sourceSubmissionIds: authority.sourceSubmissionIds,
    mainAgentId: authority.mainAgentId,
    mainGeneration: authority.mainGeneration,
    candidateWorkspaceIds: await validatedCandidates(call, candidateIds),
    ...(input.selectedWorkspaceId === undefined
      ? {}
      : { selectedWorkspaceId: input.selectedWorkspaceId }),
    ...(newWorkspace === undefined ? {} : { newWorkspace }),
    requestText: input.requestText,
    ...(summary === undefined ? {} : { summary }),
    revision: 1,
    createdAt: call.now,
    updatedAt: call.now,
  }
  const existing = await getHandoff(call.db, key)
  if (existing === undefined) {
    const inserted = await insertHandoff(call.db, record)
    if (!inserted) throw new Error('handoff_conflict')
    return viewOf(record)
  }
  if (sameProposal(existing, record)) return viewOf(existing)
  throw new Error('handoff_conflict')
}

export async function handoffDestination(
  db: ManagementDb,
  workspaceId: string,
): Promise<HandoffDestination | null> {
  const row = await findWorkspaceById(db, workspaceId)
  if (!row || row.status === 'creating') return null
  return {
    workspaceId,
    revision: row.projectionRevision,
    name: row.name,
    instructions: row.instructions,
    memberIds: row.memberIds,
    updatedAt: row.updatedAt,
  }
}

export async function getHandoffView(db: ManagementDb, key: string): Promise<HandoffView> {
  const record = await getHandoff(db, key)
  if (record === undefined) throw new TypeError(`Unknown handoff: ${key}`)
  return viewOf(record)
}

export async function handoffReceiptsForRequests(
  db: ManagementDb,
  sourceAgentId: string,
  requestIds: readonly string[],
): Promise<HandoffView[]> {
  const unique = [...new Set(requestIds)].slice(0, 200)
  return (await listHandoffsBySourceRequests(db, sourceAgentId, unique)).map(viewOf)
}

export async function handoffReceipts(
  db: ManagementDb,
  sourceAgentId: string,
  sourceRequestId: string,
): Promise<HandoffView[]> {
  return (await listHandoffsBySource(db, sourceAgentId, sourceRequestId)).map(viewOf)
}

export async function updateHandoffProposal(
  call: ManagementCall,
  key: string,
  request: HandoffUpdateRequest,
): Promise<HandoffView> {
  const existing = await getHandoff(call.db, key)
  if (existing === undefined) throw new TypeError(`Unknown handoff: ${key}`)
  if (existing.revision !== request.expectedRevision) throw new Error('handoff_conflict')
  if (existing.state !== 'proposed') {
    throw new Error('handoff_conflict')
  }
  if (
    existing.newWorkspace !== undefined &&
    (request.workspaceIds !== undefined || request.selectedWorkspaceId !== undefined)
  ) {
    throw new Error('handoff_conflict')
  }
  if (existing.newWorkspace === undefined && request.newWorkspace !== undefined) {
    throw new Error('handoff_conflict')
  }
  const action = request.action ?? existing.action
  const requestText = request.requestText ?? existing.requestText
  const summary =
    request.summary === undefined ? existing.summary : request.summary.trim() || undefined
  const candidateIds = [...new Set(request.workspaceIds ?? existing.candidateWorkspaceIds)]
  const selectedWorkspaceId =
    request.selectedWorkspaceId === undefined
      ? existing.selectedWorkspaceId
      : request.selectedWorkspaceId
  const newWorkspace =
    request.newWorkspace === undefined
      ? existing.newWorkspace
      : {
          name: request.newWorkspace.name,
          ...(request.newWorkspace.instructions === undefined
            ? {}
            : { instructions: request.newWorkspace.instructions }),
          memberIds: request.newWorkspace.memberIds ??
            existing.newWorkspace?.memberIds ?? [existing.mainAgentId],
        }
  if (newWorkspace !== undefined && candidateIds.length > 0) {
    throw new TypeError('handoff_destination_required')
  }
  if (newWorkspace === undefined && (candidateIds.length < 1 || candidateIds.length > 5)) {
    throw new TypeError('handoff_destination_required')
  }
  if (selectedWorkspaceId !== undefined && !candidateIds.includes(selectedWorkspaceId)) {
    throw new TypeError('handoff_destination_required')
  }
  await validatedCandidates(
    call,
    candidateIds.filter(
      (id) => id === selectedWorkspaceId || !existing.candidateWorkspaceIds.includes(id),
    ),
  )
  const next: HandoffRecord = {
    ...existing,
    state: 'proposed',
    action,
    requestText,
    ...(summary === undefined ? {} : { summary }),
    candidateWorkspaceIds: candidateIds,
    ...(selectedWorkspaceId === undefined ? {} : { selectedWorkspaceId }),
    ...(newWorkspace === undefined
      ? {}
      : {
          newWorkspace: await revalidateNewWorkspace(
            call.db,
            newWorkspace,
            existing.mainAgentId,
            false,
          ),
        }),
    ...(existing.error === undefined ? {} : { error: undefined }),
    revision: existing.revision + 1,
    updatedAt: call.now,
  }
  if (summary === undefined) delete next.summary
  if (next.error === undefined) delete next.error
  if (!(await updateHandoff(call.db, next, existing.revision))) throw new Error('handoff_conflict')
  return viewOf(next)
}

export async function dismissHandoff(
  call: ManagementCall,
  key: string,
  request: HandoffDismissRequest,
): Promise<HandoffView> {
  const existing = await getHandoff(call.db, key)
  if (existing === undefined) throw new TypeError(`Unknown handoff: ${key}`)
  if (request.expectedRevision !== undefined && existing.revision !== request.expectedRevision) {
    throw new Error('handoff_conflict')
  }
  if (existing.state === 'dismissed') return viewOf(existing)
  if (existing.state === 'opened' || existing.state === 'sent' || existing.state === 'sending') {
    throw new Error('handoff_conflict')
  }
  const next: HandoffRecord = {
    ...existing,
    state: 'dismissed',
    revision: existing.revision + 1,
    updatedAt: call.now,
  }
  if (!(await updateHandoff(call.db, next, existing.revision))) throw new Error('handoff_conflict')
  return viewOf(next)
}
