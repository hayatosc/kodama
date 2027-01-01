import type {
  HandoffAction,
  HandoffConfirmRequest,
  HandoffDestination,
  HandoffDismissRequest,
  HandoffNewWorkspace,
  HandoffProposalInput,
  HandoffRetryRequest,
  HandoffRewrite,
  HandoffUpdateRequest,
  HandoffView,
} from '../../protocol.ts'
import { isTrivialAcknowledgement } from '../../shared/acknowledgement.ts'
import type { ManagementDb } from '../registry/db.ts'
import type { ManagementCall } from '../registry/agents.ts'
import { activeMainAgent } from '../registry/main-agent.ts'
import { listRegistryAgentsByIds } from '../registry/registry-db.ts'
import { findWorkspaceById } from '../registry/workspace.ts'
import {
  directiveUsedElsewhere,
  getHandoff,
  insertHandoff,
  listHandoffsBySource,
  listHandoffsBySourceRequests,
  otherActiveWorkspaceNames,
  startDirectedHandoff,
  updateHandoff,
  type HandoffRecord,
} from '../registry/handoff.ts'
import { createWorkspace, getWorkspace, sendWorkspaceMessage } from './workspaces.ts'

export interface HandoffAuthority {
  rewrite?: HandoffRewrite
  sourceAgentId: string
  sourceRequestId: string
  sourceSubmissionIds: string[]
  mainAgentId: string
  mainGeneration: number
}

function viewOf(record: HandoffRecord): HandoffView {
  return {
    handoffKey: record.handoffKey,
    state: record.state,
    action: record.action,
    sourceAgentId: record.sourceAgentId,
    sourceRequestId: record.sourceRequestId,
    sourceSubmissionIds: record.sourceSubmissionIds,
    sourceLink: `/?agent=${record.sourceAgentId}&request=${record.sourceRequestId}`,
    mainAgentId: record.mainAgentId,
    mainGeneration: record.mainGeneration,
    candidateWorkspaceIds: record.candidateWorkspaceIds,
    ...(record.selectedWorkspaceId === undefined
      ? {}
      : { selectedWorkspaceId: record.selectedWorkspaceId }),
    ...(record.newWorkspace === undefined ? {} : { newWorkspace: record.newWorkspace }),
    requestText: record.requestText,
    ...(record.summary === undefined ? {} : { summary: record.summary }),
    ...(record.resultWorkspaceId === undefined
      ? {}
      : { resultWorkspaceId: record.resultWorkspaceId }),
    ...(record.resultMessageId === undefined ? {} : { resultMessageId: record.resultMessageId }),
    ...(record.destinationLink === undefined ? {} : { destinationLink: record.destinationLink }),
    ...(record.state === 'sent' && record.error === 'workspace_member_selection_required'
      ? { needsMemberSelection: true }
      : record.error === undefined
        ? {}
        : { error: record.error }),
    revision: record.revision,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
  }
}

function handoffKey(authority: HandoffAuthority): string {
  return `handoff-${authority.mainAgentId}-${authority.mainGeneration}-${authority.sourceRequestId}`
}

function sameDestination(a: HandoffRecord, b: HandoffRecord): boolean {
  return (
    a.action === b.action &&
    a.requestText === b.requestText &&
    (a.summary ?? '') === (b.summary ?? '') &&
    JSON.stringify(a.candidateWorkspaceIds) === JSON.stringify(b.candidateWorkspaceIds) &&
    a.selectedWorkspaceId === b.selectedWorkspaceId &&
    JSON.stringify(a.newWorkspace ?? null) === JSON.stringify(b.newWorkspace ?? null)
  )
}

function sameProposal(a: HandoffRecord, b: HandoffRecord): boolean {
  return sameDestination(a, b) && a.mainGeneration === b.mainGeneration
}

async function eligibleMemberIds(
  db: ManagementDb,
  memberIds: readonly string[],
): Promise<string[]> {
  const unique = [...new Set(memberIds)]
  if (unique.length > 50) throw new TypeError('handoff_too_many_members')
  const rows = await listRegistryAgentsByIds(db, unique)
  const eligible = new Set(
    rows
      .filter((row) => row.kind === 'working' && row.status === 'active')
      .map((row) => row.agentId),
  )
  for (const id of unique) {
    if (!eligible.has(id)) throw new TypeError(`handoff_ineligible_recipient: ${id}`)
  }
  return unique
}

async function validatedCandidates(
  call: ManagementCall,
  workspaceIds: readonly string[],
): Promise<string[]> {
  const unique = [...new Set(workspaceIds)]
  for (const id of unique) {
    const view = await getWorkspace(call, id).catch(() => undefined)
    if (view === undefined || view.status !== 'active') {
      throw new TypeError(`handoff_destination_unavailable: ${id}`)
    }
  }
  return unique
}

/** The text after a directive that names the destination; undefined when it names another one. */
function directiveBody(content: string, action: HandoffAction, name: string): string | undefined {
  const text = content.trim()
  if (action === 'open') {
    return [
      `${name}を開いて`,
      `${name}を開く`,
      `${name}を表示して`,
      `${name}を移動して`,
      `open ${name}`,
    ].includes(text)
      ? ''
      : undefined
  }
  const prefix = [
    `${name}に送って：`,
    `${name}に送って:`,
    `${name}へ送って：`,
    `${name}へ送って:`,
    `send to ${name}:`,
  ].find((item) => text.startsWith(item))
  return prefix === undefined ? undefined : text.slice(prefix.length).trim()
}

function explicitDirective(
  content: string,
  action: HandoffAction,
  destinationName: string,
  requestText: string,
): boolean {
  const body = directiveBody(content, action, destinationName)
  return body !== undefined && (action === 'open' || body === requestText.trim())
}

async function revalidateNewWorkspace(
  db: ManagementDb,
  newWorkspace: HandoffNewWorkspace,
  mainAgentId: string,
  includeMain: boolean,
): Promise<HandoffNewWorkspace> {
  const memberIds = includeMain
    ? [...new Set([mainAgentId, ...newWorkspace.memberIds])]
    : newWorkspace.memberIds
  return { ...newWorkspace, memberIds: await eligibleMemberIds(db, memberIds) }
}

async function validateRecord(call: ManagementCall, record: HandoffRecord): Promise<HandoffRecord> {
  if (record.newWorkspace !== undefined) {
    return {
      ...record,
      newWorkspace: await revalidateNewWorkspace(
        call.db,
        record.newWorkspace,
        record.mainAgentId,
        false,
      ),
    }
  }
  const destinationId =
    record.selectedWorkspaceId !== undefined
      ? record.selectedWorkspaceId
      : record.candidateWorkspaceIds.length === 1
        ? record.candidateWorkspaceIds[0]
        : undefined
  if (destinationId !== undefined) {
    if (!record.candidateWorkspaceIds.includes(destinationId)) {
      throw new TypeError('handoff_destination_required')
    }
    await validatedCandidates(call, [destinationId])
    if (record.action !== 'open') {
      // The room stores an acknowledgement without starting a reply, so it needs no recipient.
      const acknowledgement = isTrivialAcknowledgement(record.requestText)
      const view = await getWorkspace(call, destinationId).catch(() => undefined)
      if (
        view === undefined ||
        view.status !== 'active' ||
        !view.members.some(
          (member) =>
            member.status === 'active' && (acknowledgement || member.participation !== 'mentioned'),
        )
      ) {
        throw new TypeError(`handoff_destination_unavailable: ${destinationId}`)
      }
    }
  } else if (record.candidateWorkspaceIds.length !== 1) {
    throw new TypeError('handoff_destination_required')
  }
  return record
}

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

export async function retryHandoff(
  call: ManagementCall,
  key: string,
  request: HandoffRetryRequest,
): Promise<HandoffView> {
  const existing = await getHandoff(call.db, key)
  if (existing === undefined) throw new TypeError(`Unknown handoff: ${key}`)
  if (existing.state === 'opened' || existing.state === 'sent') return viewOf(existing)
  if (existing.state === 'proposed') throw new Error('handoff_confirmation_required')
  if (existing.state === 'dismissed') throw new Error('handoff_conflict')
  if (request.expectedRevision !== undefined && existing.revision !== request.expectedRevision) {
    throw new Error('handoff_conflict')
  }
  return executeHandoff(call, existing, {})
}

async function executeHandoff(
  call: ManagementCall,
  initial: HandoffRecord,
  options: HandoffConfirmRequest & {
    authority?: {
      sourceAgentId: string
      sourceRequestId: string
      sourceInputContent: string
    }
  },
): Promise<HandoffView> {
  let record = initial
  if (record.state === 'opened' || record.state === 'sent') return viewOf(record)
  if (record.state === 'dismissed') throw new Error('handoff_conflict')
  if (options.expectedRevision !== undefined && record.revision !== options.expectedRevision) {
    throw new Error('handoff_conflict')
  }

  const active = await activeMainAgent(call.db, record.mainAgentId, call.now)
  if (active === undefined || active.generation !== record.mainGeneration) {
    throw new Error('handoff_authority_lost')
  }
  const selectedWorkspaceId =
    record.state === 'proposed'
      ? (options.selectedWorkspaceId ?? record.selectedWorkspaceId)
      : record.selectedWorkspaceId
  if (selectedWorkspaceId !== undefined) {
    if (!record.candidateWorkspaceIds.includes(selectedWorkspaceId)) {
      throw new TypeError('handoff_destination_required')
    }
  }
  if (record.newWorkspace === undefined && selectedWorkspaceId === undefined) {
    if (record.candidateWorkspaceIds.length !== 1)
      throw new TypeError('handoff_destination_required')
  }
  const destinationWorkspaceId =
    selectedWorkspaceId ??
    (record.newWorkspace === undefined ? record.candidateWorkspaceIds[0] : undefined)
  const destinationName =
    record.newWorkspace?.name ??
    (destinationWorkspaceId === undefined
      ? undefined
      : (await getWorkspace(call, destinationWorkspaceId).catch(() => undefined))?.name)
  if (options.explicitInput === true) {
    const authority = options.authority
    if (
      authority === undefined ||
      authority.sourceAgentId !== record.sourceAgentId ||
      record.newWorkspace !== undefined ||
      record.summary !== undefined ||
      destinationWorkspaceId === undefined ||
      destinationName === undefined ||
      !explicitDirective(
        authority.sourceInputContent,
        record.action,
        destinationName,
        record.requestText,
      )
    ) {
      throw new Error('handoff_confirmation_required')
    }
    const others = await otherActiveWorkspaceNames(call.db, destinationWorkspaceId)
    if (
      others.some(
        (name) => directiveBody(authority.sourceInputContent, record.action, name) !== undefined,
      )
    ) {
      throw new Error('handoff_confirmation_required')
    }
  }
  // A retry may only need the receipt of a committed post, so the room decides whether
  // it can still accept the request. Fresh proposals stay editable when validation fails.
  const fresh = record.state === 'proposed'
  if (fresh) {
    record = await validateRecord(call, {
      ...record,
      ...(selectedWorkspaceId === undefined ? {} : { selectedWorkspaceId }),
    })
  }
  const directive = options.explicitInput === true ? options.authority : undefined
  if (
    directive !== undefined &&
    (await directiveUsedElsewhere(call.db, directive, record.handoffKey))
  ) {
    throw new Error('handoff_confirmation_required')
  }
  const sending: HandoffRecord = {
    ...record,
    state: 'sending',
    ...(selectedWorkspaceId === undefined ? {} : { selectedWorkspaceId }),
    revision: record.revision + 1,
    updatedAt: call.now,
  }
  if (record.error === undefined) delete sending.error
  if (record.state !== 'sending') {
    const started =
      directive === undefined
        ? await updateHandoff(call.db, sending, record.revision)
        : await startDirectedHandoff(call.db, sending, record.revision, directive, call.source)
    if (!started) {
      const current = await getHandoff(call.db, record.handoffKey)
      if (
        current !== undefined &&
        (current.state === 'opened' || current.state === 'sent' || current.state === 'sending')
      ) {
        return viewOf(current)
      }
      // Another proposal can take the directive between the check above and this write.
      if (
        directive !== undefined &&
        (await directiveUsedElsewhere(call.db, directive, record.handoffKey))
      ) {
        throw new Error('handoff_confirmation_required')
      }
      throw new Error('handoff_conflict')
    }
    record = sending
  }
  try {
    let workspaceId = record.resultWorkspaceId
    if (record.newWorkspace !== undefined) {
      if (workspaceId === undefined) {
        const created = await createWorkspace(call, {
          requestId: `handoff-create-${record.handoffKey}`,
          name: record.newWorkspace.name,
          instructions: record.newWorkspace.instructions ?? '',
          memberIds: record.newWorkspace.memberIds,
        })
        workspaceId = created.workspaceId
      }
    } else if (workspaceId === undefined) {
      if (destinationWorkspaceId === undefined) throw new TypeError('handoff_destination_required')
      const destination = await findWorkspaceById(call.db, destinationWorkspaceId)
      if (
        destination === undefined ||
        (destination.status !== 'active' && (fresh || record.action === 'open'))
      ) {
        throw new TypeError('handoff_destination_unavailable')
      }
      workspaceId = destination.workspaceId
    }
    if (record.action === 'open') {
      const final: HandoffRecord = {
        ...record,
        state: 'opened',
        selectedWorkspaceId: destinationWorkspaceId ?? record.selectedWorkspaceId,
        resultWorkspaceId: workspaceId,
        destinationLink: `/workspaces/${workspaceId}`,
        revision: record.revision + 1,
        updatedAt: call.now,
      }
      if (final.selectedWorkspaceId === undefined) delete final.selectedWorkspaceId
      delete final.error
      if (!(await updateHandoff(call.db, final, record.revision))) {
        const current = await getHandoff(call.db, record.handoffKey)
        if (current !== undefined) return viewOf(current)
        throw new Error('handoff_conflict')
      }
      return viewOf(final)
    }
    if (fresh && record.newWorkspace === undefined) {
      const current = await getWorkspace(call, workspaceId).catch(() => undefined)
      if (current === undefined || current.status !== 'active') {
        throw new TypeError('handoff_destination_unavailable')
      }
      const members = await listRegistryAgentsByIds(
        call.db,
        current.members.map((member) => member.agentId),
      )
      if (!members.some((member) => member.kind === 'working' && member.status === 'active')) {
        throw new TypeError('handoff_destination_unavailable')
      }
    }
    const sent = await sendWorkspaceMessage(call, workspaceId, {
      requestId: `handoff-send-${record.handoffKey}`,
      content: record.requestText,
      ...(record.summary === undefined ? {} : { context: `Summary: ${record.summary}` }),
      ...(!fresh && record.summary !== undefined ? { previousContext: record.summary } : {}),
    })
    const final: HandoffRecord = {
      ...record,
      state: 'sent',
      selectedWorkspaceId: destinationWorkspaceId ?? record.selectedWorkspaceId,
      resultWorkspaceId: workspaceId,
      resultMessageId: sent.message.messageId,
      destinationLink: `/workspaces/${workspaceId}?message=${sent.message.messageId}`,
      revision: record.revision + 1,
      updatedAt: call.now,
    }
    if (final.selectedWorkspaceId === undefined) delete final.selectedWorkspaceId
    if (sent.needsMemberSelection) final.error = 'workspace_member_selection_required'
    else delete final.error
    if (!(await updateHandoff(call.db, final, record.revision))) {
      const current = await getHandoff(call.db, record.handoffKey)
      if (current !== undefined) return viewOf(current)
      throw new Error('handoff_conflict')
    }
    return viewOf(final)
  } catch (error) {
    const failed: HandoffRecord = {
      ...record,
      state: 'failed',
      error: error instanceof Error ? error.message : String(error),
      revision: record.revision + 1,
      updatedAt: call.now,
    }
    if (!(await updateHandoff(call.db, failed, record.revision))) {
      const current = await getHandoff(call.db, record.handoffKey)
      if (current !== undefined) return viewOf(current)
    }
    return viewOf(failed)
  }
}

export async function confirmHandoff(
  call: ManagementCall,
  key: string,
  options: HandoffConfirmRequest & {
    authority?: {
      sourceAgentId: string
      sourceRequestId: string
      sourceInputContent: string
    }
  } = {},
): Promise<HandoffView> {
  const existing = await getHandoff(call.db, key)
  if (existing === undefined) throw new TypeError(`Unknown handoff: ${key}`)
  return executeHandoff(call, existing, options)
}
