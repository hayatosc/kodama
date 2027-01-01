import { sha256Hex } from '../../../shared/hash.ts'

export function workReportFailure(error: unknown): {
  state: 'rejected' | 'retryable'
  error: string
} {
  const message = error instanceof Error ? error.message : String(error)
  if (
    message.startsWith('workspace_work_report_rejected:') ||
    message.includes('workspace_unavailable') ||
    message.includes('work_report_unauthorized')
  ) {
    return { state: 'rejected', error: message }
  }
  return { state: 'retryable', error: message }
}

export async function workReportPayloadHash(input: {
  workspaceId: string
  workId: string
  sourceMessageId: string
  assigneeAgentId: string
  memberGeneration: number
  content: string
}): Promise<string> {
  return sha256Hex(
    JSON.stringify([
      input.workspaceId,
      input.workId,
      input.sourceMessageId,
      input.assigneeAgentId,
      input.memberGeneration,
      input.content,
    ]),
  )
}
