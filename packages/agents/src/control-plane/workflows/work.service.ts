import { findAgentById } from '../registry.repository.ts'
import { findWorkspaceById } from '../workspace.repository.ts'
import { getWork, getWorkByRequest, insertWork, type WorkRecord } from '../work.repository.ts'
import { uuidv7 } from '../../lib/uuid.ts'
import { workspaceObjectName } from '../../lib/workspace-object-name.ts'
import { workObjectName } from '../../lib/work-object-name.ts'
import type { WorkStartRequest, WorkView } from '../../protocol.ts'
import type { ManagementCall } from './agents.service.ts'

async function workspaceSource(call: ManagementCall, workspaceId: string, messageId: string) {
  return call.env.AGENTS.getByName(workspaceObjectName(workspaceId)).workspaceWorkSource({
    messageId,
  })
}

function sameWorkPayload(
  record: WorkRecord | undefined,
  input: WorkStartRequest,
  sourceContent: string,
  memberGeneration: number,
): boolean {
  if (record === undefined) return false
  return (
    record.sourceMessageId === input.sourceMessageId &&
    record.assigneeAgentId === input.assigneeAgentId &&
    record.title === input.title &&
    record.context === input.context &&
    record.sourceContent === sourceContent &&
    record.memberGeneration === memberGeneration &&
    JSON.stringify(record.inputIds) === JSON.stringify(input.inputIds ?? [])
  )
}

async function startExisting(
  call: ManagementCall,
  assigneeAgentId: string,
  workId: string,
  workspaceId: string,
) {
  const result = await call.env.AGENTS.getByName(workObjectName(assigneeAgentId, workId)).startWork(
    workId,
  )
  return {
    ...result,
    workspaceStatus: 'active' as const,
    workspaceLink: `/workspaces/${workspaceId}`,
  }
}

export async function startWork(call: ManagementCall, input: WorkStartRequest): Promise<WorkView> {
  if ((input.inputIds?.length ?? 0) > 0) throw new TypeError('work_inputs_unavailable')
  const workspace = await findWorkspaceById(call.db, input.workspaceId)
  const assignee = await findAgentById(call.db, input.assigneeAgentId)
  if (workspace === undefined || workspace.status !== 'active') {
    throw new TypeError('workspace_unavailable')
  }
  if (
    assignee === undefined ||
    assignee.kind !== 'working' ||
    assignee.status !== 'active' ||
    !workspace.memberIds.includes(input.assigneeAgentId)
  ) {
    throw new TypeError('work_assignee_unavailable')
  }
  const source = await workspaceSource(call, input.workspaceId, input.sourceMessageId)
  if (
    source === undefined ||
    source.status !== 'active' ||
    source.message.actorKind !== 'operator' ||
    source.message.content.trim().length === 0 ||
    !source.memberIds.includes(input.assigneeAgentId)
  ) {
    throw new TypeError('work_source_not_operator')
  }
  const memberGeneration = source.memberGenerations[input.assigneeAgentId] ?? 1
  const existing = await getWorkByRequest(call.db, input.workspaceId, input.requestId)
  if (existing !== undefined) {
    if (!sameWorkPayload(existing, input, source.message.content, memberGeneration)) {
      throw new Error('work_conflict')
    }
    return startExisting(call, input.assigneeAgentId, existing.workId, input.workspaceId)
  }
  const workId = uuidv7(call.now)
  const created = await insertWork(call.db, {
    workId,
    workspaceId: input.workspaceId,
    sourceAgentId: input.assigneeAgentId,
    sourceMessageId: input.sourceMessageId,
    sourceRequestId: input.requestId,
    assigneeAgentId: input.assigneeAgentId,
    title: input.title,
    context: input.context,
    sourceContent: source.message.content,
    workspaceRevision: source.revision,
    memberGeneration,
    inputIds: input.inputIds ?? [],
    status: 'queued',
    revision: 1,
    createdAt: call.now,
    updatedAt: call.now,
  })
  if (!created) {
    const raced = await getWorkByRequest(call.db, input.workspaceId, input.requestId)
    if (!sameWorkPayload(raced, input, source.message.content, memberGeneration)) {
      throw new Error('work_conflict')
    }
    if (raced === undefined) throw new Error('work_conflict')
    return startExisting(call, input.assigneeAgentId, raced.workId, input.workspaceId)
  }
  return startExisting(call, input.assigneeAgentId, workId, input.workspaceId)
}

export async function readWork(
  call: ManagementCall,
  workspaceId: string,
  workId: string,
): Promise<WorkView> {
  const row = await getWork(call.db, workId)
  if (row === undefined || row.workspaceId !== workspaceId) {
    throw new TypeError(`Unknown work: ${workId}`)
  }
  const source = await workspaceSource(call, workspaceId, row.sourceMessageId)
  if (
    source === undefined ||
    source.status !== 'active' ||
    !source.memberIds.includes(row.assigneeAgentId) ||
    (source.memberGenerations[row.assigneeAgentId] ?? 1) !== row.memberGeneration
  ) {
    throw new TypeError(`Unknown work: ${workId}`)
  }
  return {
    ...row,
    workspaceStatus: source.status,
    workspaceLink: `/workspaces/${workspaceId}`,
  }
}
