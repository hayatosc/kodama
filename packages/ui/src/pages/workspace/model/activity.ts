import { activityOf, reportActivity, type ActivityItem } from '#entities/activity/index.js'
import { joinFacts } from '#shared/lib/facts.js'
import { formatToolDisplayName, type McpToolDisplayMap } from '#shared/lib/mcp.js'
import { preview } from '#shared/lib/preview.js'
import { taskLabel } from '#shared/lib/schedule.js'
import {
  approvalEntryKey,
  approvalSlots,
  failed,
  resultObject,
  transcriptView,
  type AgentLive,
  type ApprovalDecision,
} from './transcript.js'
import type {
  AgentSummary,
  DeferredCallView,
  NotificationItem,
  ScheduledTaskView,
  TaskProgressView,
} from '@kodama/agents/protocol'

type ActivityData = {
  live: AgentLive
  agents: readonly Pick<AgentSummary, 'agentId' | 'displayName'>[]
  notifications: readonly NotificationItem[]
  progress: readonly TaskProgressView[]
  tasks: readonly ScheduledTaskView[]
  approvals: readonly DeferredCallView[]
  decisions?: readonly ApprovalDecision[] | undefined
  mcpTools?: McpToolDisplayMap | undefined
  runningLabel?: string | undefined
}

type Request = Extract<AgentLive['items'][number], { kind: 'user' | 'peer' }>

type Turn = {
  request: Request
  reply?: string
  task?: ActivityItem
  waiting: DeferredCallView[]
  error?: boolean
  decisions?: Set<string>
  resolution?: string
}

function approvalLabel(
  call: DeferredCallView,
  count: number,
  tools: McpToolDisplayMap | undefined,
): string {
  const label = call.prompt
    ? preview(call.prompt.question)
    : formatToolDisplayName(call.toolName, tools)
  return count > 1 ? `${label} ほか${count - 1}件` : label
}

function requestActivity(
  turn: Turn,
  live: AgentLive,
  current: boolean,
  data: ActivityData,
): ActivityItem | undefined {
  const { request, reply, waiting, task } = turn
  const first = waiting[0]
  if (task && !first && !turn.error && !(current && failed(live))) {
    task.entryKey = request.key
    return undefined
  }
  const title = preview(request.text) || 'メッセージ'
  const sender =
    request.kind === 'peer'
      ? (data.agents.find((agent) => agent.agentId === request.senderAgentId)?.displayName ??
        '他のエージェント')
      : undefined
  const item: ActivityItem = {
    id: request.key,
    entryKey: request.key,
    source: sender ? 'peer' : 'run',
    summary: sender ? `${sender} からの依頼: ${title}` : title,
    at: new Date(request.timestamp).toISOString(),
  }
  if (first)
    return {
      ...item,
      entryKey: approvalEntryKey(first),
      at: new Date(first.createdAt).toISOString(),
      status: 'waiting',
      detail: approvalLabel(first, waiting.length, data.mcpTools),
    }
  if (current && live.running)
    return {
      ...item,
      status: 'in_progress',
      ...(data.runningLabel && data.runningLabel !== title && { detail: data.runningLabel }),
    }
  if (turn.error || (current && failed(live))) return { ...item, outcome: 'failed' }
  if (
    current &&
    live.outcome?.status === 'unanswered' &&
    live.outcome.inputEntryId === request.entryId
  )
    return { ...item, outcome: live.outcome.reason === 'aborted' ? 'cancelled' : 'unanswered' }
  const detail = reply ? preview(reply) : turn.resolution
  if (!detail) return undefined
  return { ...item, detail, outcome: 'succeeded' }
}

export function workActivity(data: ActivityData): ActivityItem[] {
  const { live, progress, tasks, approvals, decisions, agents, notifications, mcpTools } = data
  const { items: transcript, reports } = transcriptView(live)
  const items: ActivityItem[] = []
  const outbox = new Map<number, NotificationItem>()
  for (const notice of notifications) {
    if (notice.source === 'approval') continue
    if (notice.source === 'outbox' && reports.has(notice.seq)) outbox.set(notice.seq, notice)
    else items.push(activityOf(notice, { agents, mcpTools }))
  }
  for (const [seq, report] of reports) {
    const notice = outbox.get(seq)
    items.push({
      ...reportActivity({
        seq,
        ...report,
        ...(notice && {
          createdAt: notice.createdAt,
          readAt: notice.readAt,
          outcome: notice.outcome,
        }),
      }),
      entryKey: report.entryKey,
    })
  }
  const checkpoints = new Map<string, ActivityItem>()
  for (const task of progress) {
    const item: ActivityItem = {
      id: `task-${task.slug}`,
      source: 'task',
      at: new Date(task.updatedAt).toISOString(),
      summary: preview(task.title) || task.title,
      detail: preview(task.summary),
      status: task.status,
    }
    items.push(item)
    checkpoints.set(task.slug, item)
  }
  const { slots, remaining } = approvalSlots(live, approvals, decisions ?? [])
  const unlinked = new Map(remaining.map((call) => [call.approvalId, call]))
  let turn: Turn | undefined
  let scheduled: Extract<AgentLive['items'][number], { kind: 'scheduled' }> | undefined
  function finish(current: boolean): void {
    if (!turn) return
    const item = requestActivity(turn, live, current, data)
    if (item) items.push(item)
    turn = undefined
  }
  for (const item of transcript) {
    switch (item.kind) {
      case 'user':
      case 'scheduled':
      case 'peer':
      case 'event':
        if (
          item.kind === 'event' &&
          item.decisions?.some(({ approvalId }) => turn?.decisions?.has(approvalId))
        )
          break
        finish(false)
        turn =
          item.kind === 'user' || item.kind === 'peer' ? { request: item, waiting: [] } : undefined
        scheduled = item.kind === 'scheduled' ? item : undefined
        break
      case 'assistant':
        if (turn && !item.plain && item.text.trim()) {
          turn.reply = item.text
          delete turn.error
        }
        break
      case 'failed':
      case 'attempt-error':
        if (turn) turn.error = true
        break
      case 'tool': {
        const slot = slots.get(item.key)
        if (typeof slot === 'object') {
          if (turn) turn.waiting.push(slot)
          else unlinked.set(slot.approvalId, slot)
        }
        if (!turn) break
        delete turn.reply
        delete turn.error
        const receipt = live.tools[item.key]
        if (receipt?.state !== 'done') break
        if (typeof slot === 'string') {
          const id = resultObject(receipt.result)?.approvalId
          if (typeof id === 'string') {
            turn.decisions ??= new Set()
            turn.decisions.add(id)
            turn.resolution = joinFacts([formatToolDisplayName(item.name, mcpTools), slot])
          }
        }
        if (item.name === 'task_write' && typeof item.args.slug === 'string') {
          const checkpoint = checkpoints.get(item.args.slug)
          if (
            checkpoint &&
            Date.parse(checkpoint.at) >= turn.request.timestamp &&
            resultObject(receipt.result)?.status === 'applied'
          )
            turn.task = checkpoint
        }
        break
      }
    }
  }
  finish(true)
  if (scheduled && live.running) {
    const task = tasks.find((row) => row.taskId === scheduled?.taskId)
    items.push({
      id: scheduled.key,
      entryKey: scheduled.key,
      source: 'schedule',
      summary: task ? taskLabel(task) : '予約したタスクの実行',
      at: new Date(scheduled.nominalAt).toISOString(),
      status: 'in_progress',
      detail: data.runningLabel || '実行中',
    })
  }
  const pending = unlinked.values().next().value
  if (pending) {
    const key = approvalEntryKey(pending)
    items.push({
      id: key,
      entryKey: key,
      source: 'approval',
      summary: approvalLabel(pending, unlinked.size, mcpTools),
      status: 'waiting',
      at: new Date(pending.createdAt).toISOString(),
    })
  }
  const active = (row: ActivityItem) =>
    Number(row.status !== undefined && row.status !== 'completed')
  return items.sort((a, b) => active(b) - active(a) || b.at.localeCompare(a.at))
}
