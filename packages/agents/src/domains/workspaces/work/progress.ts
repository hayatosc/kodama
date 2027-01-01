import type { DeferredCallView, WorkProgressView } from '../../../protocol.ts'
import { getWorksByIds, type WorkRecord } from '../../registry/work-db.ts'
import { listRegistryAgentsByIds } from '../../registry/registry-db.ts'
import { CHOICE_MIN_SELECTIONS } from '../../agent/approvals/choices.ts'
import { isRecord } from '../../../shared/record.ts'
import type { ManagementDb } from '../../registry/db.ts'
import type { WorkspaceWorkSummary } from '../../../protocol.ts'

function safeApprovalTarget(call: DeferredCallView): string | undefined {
  if (
    call.grantTarget !== undefined &&
    call.grantTarget.trim().length > 0 &&
    call.grantTarget.trim() !== call.toolName
  ) {
    return call.grantTarget.trim().slice(0, 500)
  }
  try {
    const parsed: unknown = JSON.parse(call.argumentsJson)
    if (!isRecord(parsed)) return undefined
    const safeKeys = ['filename', 'path', 'url', 'title', 'name', 'query', 'summary', 'server']
    const parts: string[] = []
    for (const key of safeKeys) {
      const value = parsed[key]
      if (typeof value === 'string' && value.trim().length > 0) {
        parts.push(`${key}: ${value.slice(0, 200)}`)
      }
    }
    if (parts.length > 0) return parts.join(' · ').slice(0, 500)
    return undefined
  } catch {
    return undefined
  }
}

export function safeWorkProgress(
  work: WorkRecord,
  calls: readonly DeferredCallView[],
  history: { role: 'user' | 'assistant'; text: string }[],
): WorkProgressView {
  return {
    workId: work.workId,
    workspaceId: work.workspaceId,
    sourceAgentId: work.sourceAgentId,
    sourceMessageId: work.sourceMessageId,
    sourceRequestId: work.sourceRequestId,
    assigneeAgentId: work.assigneeAgentId,
    title: work.title,
    context: work.context,
    inputIds: work.inputIds,
    status: work.status,
    ...(work.submissionId === undefined ? {} : { submissionId: work.submissionId }),
    ...(work.error === undefined ? {} : { error: work.error }),
    ...(work.reportState === undefined ? {} : { reportState: work.reportState }),
    ...(work.reportMessageId === undefined ? {} : { reportMessageId: work.reportMessageId }),
    ...(work.reportError === undefined ? {} : { reportError: work.reportError }),
    revision: work.revision,
    createdAt: work.createdAt,
    updatedAt: work.updatedAt,
    pending: calls
      .filter((call) => call.state === 'pending')
      .map((call) =>
        call.prompt?.kind === 'question'
          ? {
              approvalId: call.approvalId,
              kind: 'question' as const,
              question: call.prompt.question,
              choices: call.prompt.choices.map((choice, index) => ({ index, ...choice })),
              minSelections: CHOICE_MIN_SELECTIONS,
              maxSelections: call.prompt.choices.length,
              toolName: call.toolName,
              expiresAt: call.expiresAt,
            }
          : {
              approvalId: call.approvalId,
              kind: 'approval' as const,
              toolName: call.toolName,
              reason: call.reason,
              ...(safeApprovalTarget(call) === undefined
                ? {}
                : { target: safeApprovalTarget(call) }),
              expiresAt: call.expiresAt,
            },
      ),
    history,
    retryable:
      work.status === 'failed' &&
      work.reportState !== 'pending' &&
      work.reportState !== 'retryable',
  }
}

export async function workspaceWorkSummaries(
  db: ManagementDb,
  links: readonly {
    workId: string
    workspaceId: string
    assigneeAgentId: string
    memberGeneration?: number
    title: string
    status: string
    revision: number
    updatedAt: number
  }[],
  workspaceId: string,
  limit?: number,
): Promise<WorkspaceWorkSummary[]> {
  const bounded = links.filter((link) => link.workspaceId === workspaceId)
  const works = await getWorksByIds(
    db,
    bounded.map((link) => link.workId),
  )
  const agents = await listRegistryAgentsByIds(db, [
    ...new Set(works.map((work) => work.assigneeAgentId)),
  ])
  const working = new Set(
    agents
      .filter(
        (agent) =>
          agent.kind === 'working' && (agent.status === 'active' || agent.status === 'paused'),
      )
      .map((agent) => agent.agentId),
  )
  const byId = new Map(works.map((work) => [work.workId, work]))
  const summaries: WorkspaceWorkSummary[] = []
  for (const link of bounded) {
    const work = byId.get(link.workId)
    if (
      work === undefined ||
      work.workspaceId !== workspaceId ||
      work.assigneeAgentId !== link.assigneeAgentId ||
      (link.memberGeneration !== undefined && work.memberGeneration !== link.memberGeneration) ||
      !working.has(work.assigneeAgentId)
    ) {
      continue
    }
    summaries.push({
      workId: work.workId,
      workspaceId: work.workspaceId,
      assigneeAgentId: work.assigneeAgentId,
      title: work.title,
      status: work.status,
      sourceMessageId: work.sourceMessageId,
      ...(work.reportState === undefined ? {} : { reportState: work.reportState }),
      ...(work.reportMessageId === undefined ? {} : { reportMessageId: work.reportMessageId }),
      revision: work.revision,
      updatedAt: work.updatedAt,
      link: `/workspaces/${workspaceId}?work=${work.workId}`,
    })
  }
  const priority = [
    'waiting_input',
    'waiting_approval',
    'failed',
    'running',
    'queued',
    'paused',
    'completed',
    'cancelled',
  ]
  summaries.sort((left, right) => {
    const delta = priority.indexOf(left.status) - priority.indexOf(right.status)
    return delta !== 0 ? delta : right.updatedAt - left.updatedAt
  })
  return limit === undefined ? summaries : summaries.slice(0, limit)
}
