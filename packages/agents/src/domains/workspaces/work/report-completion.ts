import type { Harness } from '@earendil-works/pi-durable'
import { uuidv7 } from '../../../shared/uuid.ts'
import { workspaceObjectName } from '../../../protocol/object-names.ts'
import { setAlarmNoLaterThan } from '../../agent/runtime/alarms.ts'
import { findAgentById } from '../../registry/registry-db.ts'
import { getWork, updateWorkReport, type WorkRecord } from '../../registry/work-db.ts'
import { workReportFailure, workReportPayloadHash } from './report.ts'
import type { WorkDeps } from './object.ts'

async function roomAccepts(deps: WorkDeps, work: WorkRecord): Promise<boolean> {
  const source = await deps.env.AGENTS.getByName(
    workspaceObjectName(work.workspaceId),
  ).workspaceWorkSource({ messageId: work.sourceMessageId })
  return (
    source?.status === 'active' &&
    source.memberIds.includes(work.assigneeAgentId) &&
    (source.memberGenerations[work.assigneeAgentId] ?? 1) === work.memberGeneration
  )
}

async function attemptReport(
  deps: WorkDeps,
  work: WorkRecord,
  text: string,
): Promise<
  { state: 'published'; messageId: string } | { state: 'rejected' | 'retryable'; error: string }
> {
  const workspace = deps.env.AGENTS.getByName(workspaceObjectName(work.workspaceId))
  const content = text
  const receipt = `work-report:${work.workId}`
  const payloadHash = await workReportPayloadHash({
    workspaceId: work.workspaceId,
    workId: work.workId,
    sourceMessageId: work.sourceMessageId,
    assigneeAgentId: work.assigneeAgentId,
    memberGeneration: work.memberGeneration,
    content,
  })
  try {
    const existing = await workspace.workspaceWorkReportReceipt({
      workId: work.workId,
      receipt,
      payloadHash,
    })
    if (existing !== undefined) {
      return { state: 'published', messageId: existing.messageId }
    }
    const agent = await findAgentById(deps.call().db, work.assigneeAgentId)
    if (agent === undefined || agent.kind !== 'working' || agent.status !== 'active') {
      return { state: 'rejected', error: 'work_report_unauthorized:owner_unavailable' }
    }
    // Decide here rather than publish: the room could be restored before the update applies.
    if (agent.currentVersion !== agent.appliedVersion) {
      return (await roomAccepts(deps, work))
        ? { state: 'retryable', error: 'work_report_config_pending' }
        : { state: 'rejected', error: 'work_report_unauthorized:room_unavailable' }
    }
    const result = await workspace.workspacePublishWorkReport({
      workId: work.workId,
      receipt,
      messageId: uuidv7(Date.now()),
      workspaceId: work.workspaceId,
      authorAgentId: work.assigneeAgentId,
      authorDisplayName: agent.displayName,
      memberGeneration: work.memberGeneration,
      sourceMessageId: work.sourceMessageId,
      content,
      payloadHash,
      expectedRevision: work.workspaceRevision,
      createdAt: Date.now(),
    })
    return { state: 'published', messageId: result.message.messageId }
  } catch (error) {
    return workReportFailure(error)
  }
}

export async function completeWorkReport(
  deps: WorkDeps,
  work: WorkRecord,
  answerEntryId?: number,
  harness?: Harness,
): Promise<void> {
  const db = deps.call().db
  await setAlarmNoLaterThan(deps.ctx.storage, 'recovery', Date.now() + 1000)
  let current = work
  let text = current.reportText
  if (text === undefined) {
    if (answerEntryId === undefined) {
      await deps.transition(current, 'failed', undefined, 'work_report_missing')
      return
    }
    text = (await deps.assistantEntryText(answerEntryId, harness))?.trim() || undefined
    if (text === undefined) {
      await deps.transition(current, 'failed', undefined, 'work_report_missing')
      return
    }
    const saved = await updateWorkReport(
      db,
      current.workId,
      current.revision,
      { state: 'pending', text },
      Date.now(),
    )
    if (!saved) return
    const updated = await getWork(db, current.workId)
    if (updated === undefined) return
    current = updated
  }
  const outcome = await attemptReport(deps, current, text)
  if (outcome.state === 'published') {
    deps.ctx.storage.kv.delete('work:reportAttempts')
    deps.ctx.storage.kv.delete('work:reportNextAt')
    await updateWorkReport(
      db,
      current.workId,
      current.revision,
      { state: 'published', text, messageId: outcome.messageId, complete: true },
      Date.now(),
    )
  } else if (outcome.state === 'rejected') {
    deps.ctx.storage.kv.delete('work:reportAttempts')
    deps.ctx.storage.kv.delete('work:reportNextAt')
    await updateWorkReport(
      db,
      current.workId,
      current.revision,
      { state: 'rejected', text, error: outcome.error, complete: true },
      Date.now(),
    )
  } else {
    const attempts = (deps.ctx.storage.kv.get<number>('work:reportAttempts') ?? 0) + 1
    deps.ctx.storage.kv.put('work:reportAttempts', attempts)
    const nextAt = Date.now() + Math.min(30_000, 1000 * 2 ** Math.min(attempts, 5))
    deps.ctx.storage.kv.put('work:reportNextAt', nextAt)
    await updateWorkReport(
      db,
      current.workId,
      current.revision,
      { state: 'retryable', text, error: outcome.error, complete: false },
      Date.now(),
    )
    await setAlarmNoLaterThan(deps.ctx.storage, 'recovery', nextAt)
  }
  const final = await getWork(db, current.workId)
  if (final !== undefined) await deps.link(final)
}
