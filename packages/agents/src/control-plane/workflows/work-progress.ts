import type { DeferredCallView, WorkProgressView } from '../../protocol.ts'
import type { WorkRecord } from '../work.repository.ts'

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
              choices: call.prompt.choices,
              toolName: call.toolName,
            }
          : {
              approvalId: call.approvalId,
              kind: 'approval' as const,
              toolName: call.toolName,
              reason: call.reason,
            },
      ),
    history,
  }
}
