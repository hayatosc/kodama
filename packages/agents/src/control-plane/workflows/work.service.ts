import { findAgentById } from '../registry.repository.ts'
import { findWorkspaceById } from '../workspace.repository.ts'
import { getWork, getWorkByRequest, insertWork } from '../work.repository.ts'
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
  const inputIds = input.inputIds ?? []
  const existing = await getWorkByRequest(call.db, input.workspaceId, input.requestId)
  if (existing !== undefined) {
    if (
      existing.sourceMessageId !== input.sourceMessageId ||
      existing.assigneeAgentId !== input.assigneeAgentId ||
      existing.title !== input.title ||
      existing.context !== input.context ||
      existing.sourceContent !== source.message.content ||
      existing.memberGeneration !== memberGeneration ||
      JSON.stringify(existing.inputIds) !== JSON.stringify(inputIds)
    ) {
      throw new Error('work_conflict')
    }
    return call.env.AGENTS.getByName(
      workObjectName(input.assigneeAgentId, existing.workId),
    ).startWork(existing.workId)
  }
  const workId = uuidv7(call.now)
  let created = false
  try {
    created = await insertWork(call.db, {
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
      inputIds,
      status: 'queued',
      revision: 1,
      createdAt: call.now,
      updatedAt: call.now,
    })
  } catch (error) {
    if (!String(error).includes('UNIQUE')) throw error
  }
  if (!created) {
    const raced = await getWorkByRequest(call.db, input.workspaceId, input.requestId)
    if (
      raced === undefined ||
      raced.sourceMessageId !== input.sourceMessageId ||
      raced.assigneeAgentId !== input.assigneeAgentId ||
      raced.title !== input.title ||
      raced.context !== input.context ||
      raced.sourceContent !== source.message.content ||
      raced.memberGeneration !== memberGeneration ||
      JSON.stringify(raced.inputIds) !== JSON.stringify(inputIds)
    ) {
      throw new Error('work_conflict')
    }
    return call.env.AGENTS.getByName(workObjectName(input.assigneeAgentId, raced.workId)).startWork(
      raced.workId,
    )
  }
  return call.env.AGENTS.getByName(workObjectName(input.assigneeAgentId, workId)).startWork(workId)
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
  return row
}
