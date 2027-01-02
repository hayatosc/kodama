import type { HandoffConfirmRequest, HandoffRetryRequest, HandoffView } from '../../protocol.ts'
import type { ManagementCall } from '../registry/call.ts'
import { activeMainAgent } from '../registry/main-agent.ts'
import { listRegistryAgentsByIds } from '../registry/registry-db.ts'
import { findWorkspaceById } from '../registry/workspace.ts'
import {
  directiveUsedElsewhere,
  getHandoff,
  otherActiveWorkspaceNames,
  startDirectedHandoff,
  updateHandoff,
  type HandoffRecord,
} from '../registry/handoff.ts'
import { createWorkspace, getWorkspace, sendWorkspaceMessage } from './workspaces.ts'
import { directiveBody, explicitDirective, validateRecord, viewOf } from './handoff-shared.ts'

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
