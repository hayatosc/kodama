import { findAgentById, listRegistryAgentsByIds } from '../registry.repository.ts'
import { findWorkspaceById } from '../workspace.repository.ts'
import { getWork, getWorkByRequest, insertWork, type WorkRecord } from '../work.repository.ts'
import { uuidv7 } from '../../lib/uuid.ts'
import { parseEnum } from '../../lib/reylo.ts'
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
import { safeWorkProgress } from './work-progress.ts'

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
    JSON.stringify(record.allowedTools) ===
      JSON.stringify(
        input.allowedTools === undefined ? undefined : [...new Set(input.allowedTools)].sort(),
      ) &&
    JSON.stringify(record.inputIds) === JSON.stringify(input.inputIds ?? [])
  )
}

function startExisting(call: ManagementCall, assigneeAgentId: string, workId: string) {
  return call.env.AGENTS.getByName(workObjectName(assigneeAgentId, workId)).startWork(workId)
}

export async function startWork(call: ManagementCall, input: WorkStartRequest): Promise<WorkView> {
  if ((input.inputIds?.length ?? 0) > 0) throw new TypeError('work_inputs_unavailable')
  const allowedTools =
    input.allowedTools === undefined ? undefined : [...new Set(input.allowedTools)].sort()
  if (allowedTools?.some((tool) => !WORK_ALLOWED_TOOLS.has(tool))) {
    throw new TypeError('work_tool_forbidden')
  }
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
    return startExisting(call, input.assigneeAgentId, existing.workId)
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
    if (!sameWorkPayload(raced, input, source.message.content, memberGeneration)) {
      throw new Error('work_conflict')
    }
    if (raced === undefined) throw new Error('work_conflict')
    return startExisting(call, input.assigneeAgentId, raced.workId)
  }
  return startExisting(call, input.assigneeAgentId, workId)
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
  const assignees = [...new Set(links.map((link) => link.assigneeAgentId))]
  const agents = await listRegistryAgentsByIds(call.db, assignees)
  const visible = new Set(
    agents
      .filter((agent) => agent.kind === 'working' && agent.status === 'active')
      .map((a) => a.agentId),
  )
  const summaries = await Promise.all(
    links
      .filter((link) => visible.has(link.assigneeAgentId))
      .map(async (link) => {
        const work = await getWork(call.db, link.workId)
        if (work === undefined || work.workspaceId !== workspaceId) return undefined
        return {
          workId: link.workId,
          workspaceId: link.workspaceId,
          assigneeAgentId: link.assigneeAgentId,
          title: link.title,
          sourceMessageId: work.sourceMessageId,
          ...(work.reportState === undefined ? {} : { reportState: work.reportState }),
          ...(work.reportMessageId === undefined ? {} : { reportMessageId: work.reportMessageId }),
          status: parseEnum(
            [
              'queued',
              'running',
              'waiting_input',
              'waiting_approval',
              'paused',
              'completed',
              'failed',
              'cancelled',
            ] as const,
            link.status,
            'work status',
          ),
          revision: link.revision,
          updatedAt: link.updatedAt,
        }
      }),
  )
  return summaries.filter((item) => item !== undefined)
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
  const row = await getWork(call.db, workId)
  if (row === undefined) throw new TypeError(`Unknown work: ${workId}`)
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
