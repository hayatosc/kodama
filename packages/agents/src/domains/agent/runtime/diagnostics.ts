/** Operator diagnostics over durable Pi receipts and bounded local execution metadata. @module */
import { BACKGROUND_CONTEXT } from '@earendil-works/chord/context'
import {
  defineExtension,
  GenerationTask,
  hook,
  LiveDoc,
  ToolResultEntry,
} from '@earendil-works/pi-durable'
import type { Harness, SubmissionId } from '@earendil-works/pi-durable'
import type { ChatDiagnostics, ChatStep } from '../../../protocol.ts'
import { isRegisteredTool } from '../../capabilities/index.ts'
import type { LocalDb } from '../../object-storage/db.ts'
import { recentChatSteps, unsettledChatIds, type RecordChat } from '../../object-storage/chat.ts'
import { getDeferredCall } from '../../object-storage/approvals.ts'
import { workingExtensionTools } from './tool-permissions.ts'

const toolErrors = new Set([
  'aborted',
  'blocked',
  'invalid_arguments',
  'invalid_structured_output',
  'tool_error',
  'tool_unavailable',
  'failed',
  'cancelled',
])

// Unknown tool names and diagnostic messages can be arbitrary model output.
function toolLabel(name: string) {
  if (isRegisteredTool(name) || workingExtensionTools.has(name)) return name
  return name.startsWith('mcp_') ? 'mcp' : 'unknown'
}

/** Observe committed results, including invalid arguments and refusals that never run a tool. */
export function chatDiagnosticsExtension(recordChat: RecordChat, harness: () => Promise<Harness>) {
  return defineExtension({
    name: 'kodama-chat-diagnostics',
    hooks: [
      hook(GenerationTask, {
        afterTools: async (_, results, api, context) => {
          const live = await api.snapshot(LiveDoc, api.conversationId, context)
          if (!live?.run) return
          const session = await harness()
          const entries = await session.commit(async (tx) => {
            const rows = []
            for (const id of results) rows.push(await tx.entry(ToolResultEntry, id))
            return rows
          }, context)
          for (const entry of entries) {
            const result = entry?.model?.[0]
            if (!entry || result?.role !== 'toolResult') continue
            const code = entry.data.diagnostics.find((item) => item.severity === 'error')?.code
            recordChat(
              live.run.inputs,
              {
                message: 'chat.tool',
                tool: toolLabel(result.toolName),
                entryId: entry.id,
                taskId: live.tools?.find((slot) => slot.entry === entry.id)?.taskId,
                durationMs: result.durationMs,
                error: result.isError
                  ? code && toolErrors.has(code)
                    ? code
                    : 'tool_error'
                  : undefined,
              },
              { role: 'tool', result },
            )
          }
        },
      }),
    ],
  })
}

function failureKey(step: ChatStep): string | undefined {
  switch (step.message) {
    case 'chat.web':
      if (step.outcome === 'success') return undefined
      return [step.tool, step.stage, step.outcome, step.reason].filter(Boolean).join('.')
    case 'chat.model.finished':
      return step.stopReason === 'error' || step.stopReason === 'aborted'
        ? `model.${step.stopReason}`
        : undefined
    case 'chat.tool':
      return step.error && `${step.tool}.${step.error}`
    default:
      return undefined
  }
}

async function chatReceipt(harness: Harness, id: SubmissionId) {
  const handle = await harness.submission(id, BACKGROUND_CONTEXT)
  const receipt = await handle?.status(BACKGROUND_CONTEXT)
  if (receipt?.type !== 'input') return undefined
  const reason = receipt.status === 'unanswered' ? receipt.reason : undefined
  return {
    status: receipt.status,
    reason:
      reason === undefined || reason === 'model_error' || reason === 'aborted' ? reason : 'other',
    inputEntryId: receipt.entry,
    answerEntryId: receipt.answer,
  } as const
}

/** Only the committed Pi receipt proves how a turn ended, including a cancellation before placement. */
export async function recordSettledChats(db: LocalDb, harness: Harness, record: RecordChat) {
  for (const id of unsettledChatIds(db)) {
    const receipt = await chatReceipt(harness, id)
    if (receipt?.status === 'done' || receipt?.status === 'unanswered') {
      record([id], { message: 'chat.settled', ...receipt, status: receipt.status })
    }
  }
}

/** Never infer an answer from a model stop: Pi may retry, abort or hand off after that step. */
export async function chatDiagnostics(
  db: LocalDb,
  harness: Harness,
  agentId: string,
  now: number,
  submissionId?: number,
): Promise<ChatDiagnostics> {
  const steps = recentChatSteps(db)
  const ids = new Set<SubmissionId>()
  for (const step of steps.toReversed()) {
    for (const id of step.submissionIds)
      if (submissionId === undefined || id === submissionId) ids.add(id)
  }
  const latest = Array.from(ids).slice(0, 20)
  const events = steps.filter((step) => step.submissionIds.some((id) => latest.includes(id)))
  const failures = new Set<number>()
  const failureCounts: Record<string, number> = {}
  for (const step of events) {
    const key = failureKey(step)
    if (key) {
      failures.add(step.seq)
      failureCounts[key] = (failureCounts[key] ?? 0) + 1
    }
    if (step.message === 'chat.deferred')
      step.state = getDeferredCall(db, step.approvalId, now)?.state ?? 'unknown'
  }
  const submissions: ChatDiagnostics['submissions'] = []
  for (const id of latest) {
    const receipt = await chatReceipt(harness, id)
    const related = events.filter((step) => step.submissionIds.includes(id))
    submissions.push({
      submissionId: id,
      ...(receipt ?? { status: 'unknown' }),
      failureSeqs: related.filter((step) => failures.has(step.seq)).map((step) => step.seq),
      pendingApprovals: related.filter(
        (step) => step.message === 'chat.deferred' && step.state === 'pending',
      ).length,
      eventSeqs: related.map((step) => step.seq),
    })
  }
  return {
    agentId,
    truncated: (steps[0]?.seq ?? 1) > 1 || ids.size > latest.length,
    failureCounts,
    submissions,
    events,
  }
}
