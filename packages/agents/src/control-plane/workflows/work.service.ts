import { findAgentById } from '../registry.repository.ts'
import { findWorkspaceById } from '../workspace.repository.ts'
import { getWork, getWorkByRequest, insertWork, type WorkRecord } from '../work.repository.ts'
import { uuidv7 } from '../../lib/uuid.ts'
import { workspaceObjectName } from '../../lib/workspace-object-name.ts'
import { workObjectName } from '../../lib/work-object-name.ts'
import { WORK_ALLOWED_TOOLS } from '../../lib/work-tools.ts'
import type {
  WorkAnswerRequest,
  WorkApprovalDecisionRequest,
  WorkControlRequest,
  WorkFollowUpRequest,
  WorkStartRequest,
  WorkspaceWorkSummary,
  WorkProgressView,
  ResolveDeferredCallResponse,
  WorkView,
} from '../../protocol.ts'
import type { ManagementCall } from './agents.service.ts'
import { safeWorkProgress, workspaceWorkSummaries } from './work-progress.ts'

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
  inputIds: readonly string[],
): boolean {
  if (record === undefined) return false
  return (
    record.sourceMessageId === input.sourceMessageId &&
    record.assigneeAgentId === input.assigneeAgentId &&
    record.title === input.title &&
    record.context === (input.context ?? '') &&
    record.sourceContent === sourceContent &&
    record.memberGeneration === memberGeneration &&
    JSON.stringify(record.allowedTools) ===
      JSON.stringify(
        input.allowedTools === undefined ? undefined : [...new Set(input.allowedTools)].sort(),
      ) &&
    JSON.stringify([...new Set(record.inputIds)]) === JSON.stringify(inputIds)
  )
}

function startExisting(
  call: ManagementCall,
  assigneeAgentId: string,
  workId: string,
  deferPendingConfig: boolean,
) {
  return call.env.AGENTS.getByName(workObjectName(assigneeAgentId, workId)).startWork(
    workId,
    deferPendingConfig,
  )
}

export async function startWork(
  call: ManagementCall,
  input: WorkStartRequest,
  schedule?: { memberGeneration: number; assertDue: () => void },
): Promise<WorkView> {
  const deferPendingConfig = schedule !== undefined
  const allowedTools =
    input.allowedTools === undefined ? undefined : [...new Set(input.allowedTools)].sort()
  if (allowedTools?.some((tool) => !WORK_ALLOWED_TOOLS.has(tool))) {
    throw new TypeError('work_tool_forbidden')
  }
  const inputIds = [...new Set(input.inputIds ?? [])]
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
  if (schedule !== undefined && memberGeneration !== schedule.memberGeneration) {
    throw new TypeError('work_generation_changed')
  }
  const recover = (record: WorkRecord) => {
    if (!sameWorkPayload(record, input, source.message.content, memberGeneration, inputIds)) {
      throw new Error('work_conflict')
    }
    if (record.status === 'failed') return record
    if (schedule !== undefined) {
      const needsStart =
        record.status === 'queued' ||
        (record.status === 'running' && record.submissionId === undefined)
      if (!needsStart) return record
      schedule.assertDue()
    }
    return startExisting(call, input.assigneeAgentId, record.workId, deferPendingConfig)
  }
  const existing = await getWorkByRequest(call.db, input.workspaceId, input.requestId)
  if (existing !== undefined) return recover(existing)
  if (inputIds.length > 0) {
    try {
      await call.env.AGENTS.getByName(
        workspaceObjectName(input.workspaceId),
      ).workspaceResolveWorkInputs(inputIds)
    } catch (error) {
      if (error instanceof Error && error.message.includes('workspace_file_unavailable')) {
        throw new TypeError('work_inputs_unavailable')
      }
      throw error
    }
  }
  schedule?.assertDue()
  const workId = uuidv7(call.now)
  const created = await insertWork(call.db, {
    workId,
    workspaceId: input.workspaceId,
    sourceAgentId: input.assigneeAgentId,
    sourceMessageId: input.sourceMessageId,
    sourceRequestId: input.requestId,
    assigneeAgentId: input.assigneeAgentId,
    title: input.title,
    context: input.context ?? '',
    sourceContent: source.message.content,
    workspaceRevision: source.revision,
    memberGeneration,
    inputIds,
    ...(allowedTools === undefined ? {} : { allowedTools }),
    status: 'queued',
    revision: 1,
    createdAt: call.now,
    updatedAt: call.now,
  })
  if (!created) {
    const currentAssignee = await findAgentById(call.db, input.assigneeAgentId)
    if (currentAssignee === undefined || currentAssignee.status !== 'active') {
      throw new TypeError('work_assignee_unavailable')
    }
    const raced = await getWorkByRequest(call.db, input.workspaceId, input.requestId)
    if (raced === undefined) throw new Error('work_conflict')
    return recover(raced)
  }
  return startExisting(call, input.assigneeAgentId, workId, deferPendingConfig)
}

const REPLY_REQUEST = 'reply-'

/** Whether a member started the work from its reply, so that its context is the member's words. */
export function startedFromReply(work: WorkRecord): boolean {
  return work.sourceRequestId.startsWith(REPLY_REQUEST)
}

/** Starts one work per reply, also when the reply runs again and words it differently. */
export async function startWorkFromReply(
  call: ManagementCall,
  { turnId, ...work }: Omit<WorkStartRequest, 'requestId'> & { turnId: string },
): Promise<WorkView> {
  const requestId = `${REPLY_REQUEST}${turnId}`
  const existing = await getWorkByRequest(call.db, work.workspaceId, requestId)
  if (existing === undefined) return startWork(call, { ...work, requestId })
  if (existing.assigneeAgentId !== work.assigneeAgentId) throw new Error('work_conflict')
  return existing.status === 'queued'
    ? startExisting(call, existing.assigneeAgentId, existing.workId, false)
    : existing
}

export async function readWork(
  call: ManagementCall,
  workspaceId: string,
  workId: string,
): Promise<WorkRecord> {
  const row = await getWork(call.db, workId)
  if (row === undefined || row.workspaceId !== workspaceId) {
    throw new TypeError(`Unknown work: ${workId}`)
  }
  const source = await workspaceSource(call, workspaceId, row.sourceMessageId)
  const agent = await findAgentById(call.db, row.assigneeAgentId)
  if (
    source === undefined ||
    source.status !== 'active' ||
    !source.memberIds.includes(row.assigneeAgentId) ||
    (source.memberGenerations[row.assigneeAgentId] ?? 1) !== row.memberGeneration ||
    agent === undefined ||
    agent.kind !== 'working' ||
    (agent.status !== 'active' && agent.status !== 'paused')
  ) {
    throw new TypeError(`Unknown work: ${workId}`)
  }
  return row
}

async function workObject(call: ManagementCall, workspaceId: string, workId: string) {
  const row = await getWork(call.db, workId)
  if (row === undefined || row.workspaceId !== workspaceId) {
    throw new TypeError(`Unknown work: ${workId}`)
  }
  return call.env.AGENTS.getByName(workObjectName(row.assigneeAgentId, workId))
}

export async function listWorks(
  call: ManagementCall,
  workspaceId: string,
): Promise<WorkspaceWorkSummary[]> {
  const links = (
    await call.env.AGENTS.getByName(workspaceObjectName(workspaceId)).workspaceWorks()
  ).filter((link) => link.workspaceId === workspaceId)
  return workspaceWorkSummaries(call.db, links, workspaceId)
}

export async function workProgress(
  call: ManagementCall,
  workspaceId: string,
  workId: string,
): Promise<WorkProgressView> {
  await readWork(call, workspaceId, workId)
  const object = await workObject(call, workspaceId, workId)
  const calls = await object.workDeferredCalls(workId)
  const history = await object.workHistory(workId)
  const row = await readWork(call, workspaceId, workId)
  return safeWorkProgress(row, calls, history)
}

export async function followUpWork(
  call: ManagementCall,
  workspaceId: string,
  workId: string,
  request: WorkFollowUpRequest,
): Promise<WorkView> {
  return (await workObject(call, workspaceId, workId)).followUpWork(workId, request)
}

export async function pauseWork(
  call: ManagementCall,
  workspaceId: string,
  workId: string,
  request: WorkControlRequest,
): Promise<WorkView> {
  return (await workObject(call, workspaceId, workId)).pauseWork(workId, request)
}

export async function resumeWork(
  call: ManagementCall,
  workspaceId: string,
  workId: string,
  request: WorkControlRequest,
): Promise<WorkView> {
  return (await workObject(call, workspaceId, workId)).resumeWork(workId, request)
}

export async function stopWork(
  call: ManagementCall,
  workspaceId: string,
  workId: string,
  request: WorkControlRequest,
): Promise<WorkView> {
  return (await workObject(call, workspaceId, workId)).stopWork(workId, request)
}

export async function retryWork(
  call: ManagementCall,
  workspaceId: string,
  workId: string,
  request: WorkControlRequest,
): Promise<WorkView> {
  return (await workObject(call, workspaceId, workId)).retryWork(workId, request)
}

export async function workDeferredCalls(call: ManagementCall, workspaceId: string, workId: string) {
  return (await workObject(call, workspaceId, workId)).workDeferredCalls(workId)
}

export async function resolveWorkApproval(
  call: ManagementCall,
  workspaceId: string,
  workId: string,
  request: WorkApprovalDecisionRequest,
): Promise<ResolveDeferredCallResponse> {
  return (await workObject(call, workspaceId, workId)).resolveWorkDeferredCall(workId, request)
}

export async function answerWork(
  call: ManagementCall,
  workspaceId: string,
  workId: string,
  request: WorkAnswerRequest,
): Promise<ResolveDeferredCallResponse> {
  return (await workObject(call, workspaceId, workId)).resolveWorkDeferredCall(workId, request)
}
