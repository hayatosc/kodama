import { calendarDaysBetween } from '#shared/lib/dates.js'
import { formatToolDisplayName, mcpFailureWords, type McpToolDisplayMap } from '#shared/lib/mcp.js'
import { preview } from '#shared/lib/preview.js'
import type { AgentSummary, CompletionOutcome, NotificationItem } from '@kodama/agents/protocol'

export type ActivitySource = NotificationItem['source'] | 'run' | 'peer' | 'task'

export type ActivityItem = {
  id: string
  at: string
  source: ActivitySource
  outcome?: CompletionOutcome
  summary: string
  unread?: boolean
  detail?: string
  status?: 'in_progress' | 'blocked' | 'completed' | 'waiting'
  entryKey?: string
}

export const ACTIVITY_STATUS_WORDS = {
  in_progress: '進行中',
  blocked: '中断中',
  waiting: '確認待ち',
  completed: '完了',
  failed: '失敗',
  cancelled: '取り消し',
  unanswered: '未回答',
  succeeded: '',
}

export const ACTIVITY_SOURCE_WORDS: Record<ActivitySource, string> = {
  contact: '依頼',
  schedule: '予約',
  approval: '承認',
  outbox: '通知',
  mcp: 'MCP',
  run: '会話',
  peer: '受けた依頼',
  task: 'タスク',
}

type ActivityLabels = {
  agents?: readonly Pick<AgentSummary, 'agentId' | 'displayName'>[]
  mcpTools?: McpToolDisplayMap | undefined
}

function activitySummary(notification: NotificationItem, labels: ActivityLabels): string {
  const { source, summary, outcome, targetAgentId, toolName } = notification
  if (
    source === 'contact' &&
    (targetAgentId || summary.startsWith(`Contact ${notification.sourceId} to agent `))
  ) {
    const name = labels.agents?.find((agent) => agent.agentId === targetAgentId)?.displayName
    if (outcome === 'succeeded')
      return name ? `${name} から返信が届きました` : '依頼先から返信が届きました'
    return name ? `${name} への依頼` : 'エージェントへの依頼'
  }
  if (source === 'approval') {
    const tool = toolName ?? /^Approval requested for (\S+)$/u.exec(summary)?.[1]
    if (tool) return `${formatToolDisplayName(tool, labels.mcpTools)} の承認を依頼しました`
  }
  if (source === 'schedule' && summary === 'Schedule reached its execution limit.') {
    const task = preview(notification.details ?? '')
    return `${task ? `「${task}」` : '予約'}は上限の回数まで実行したので終了します。続けるには、もう一度予約を頼んでください。`
  }
  if (source === 'schedule' && summary.startsWith('Scheduled execution '))
    return preview(notification.details ?? '') || '予約したタスクの実行'
  if (source === 'mcp') {
    if (outcome === 'succeeded')
      return 'MCP ツールの検出が完了しました。割り当てるツールを選んでください。'
    if (summary.startsWith('MCP credential ')) return mcpFailureWords('mcp_credential_unavailable')
    if (summary.startsWith('MCP server ')) {
      if (summary.includes('schema_changed') || summary.includes('catalog_stale'))
        return mcpFailureWords('mcp_catalog_changed')
      if (summary.includes('server_disabled')) return 'MCP サーバーの有効状態を確認してください。'
      return mcpFailureWords('mcp_credential_unavailable')
    }
    return 'MCP サーバーの登録内容を確認してください。'
  }
  return summary
}

export function reportActivity(
  report: Pick<NotificationItem, 'seq' | 'summary' | 'createdAt' | 'details'> &
    Partial<Pick<NotificationItem, 'readAt' | 'outcome'>>,
): ActivityItem {
  const summary = preview(report.summary, 120) || 'エージェントからの報告'
  const detail = preview(report.details ?? '', 120)
  return {
    id: `n${report.seq}`,
    at: new Date(report.createdAt).toISOString(),
    source: 'outbox',
    outcome: report.outcome ?? 'succeeded',
    summary,
    ...(detail && detail !== summary && { detail }),
    unread: report.readAt === null,
  }
}

export function activityOf(
  notification: NotificationItem,
  labels: ActivityLabels = {},
): ActivityItem {
  if (notification.source === 'outbox') return reportActivity(notification)
  return {
    id: `n${notification.seq}`,
    at: new Date(notification.createdAt).toISOString(),
    source: notification.source,
    outcome: notification.outcome,
    summary: activitySummary(notification, labels),
    ...(notification.source === 'contact' &&
      notification.details && { detail: preview(notification.details) }),
    unread: notification.readAt === null,
  }
}

export function formatActivityDay(at: string, now: Date): string {
  const time = new Date(at)
  const days = calendarDaysBetween(time, now)
  if (days === 0) return '今日'
  if (days === 1) return '昨日'
  const year = time.getFullYear() === now.getFullYear() ? '' : `${time.getFullYear()}/`
  return `${year}${time.getMonth() + 1}/${time.getDate()}`
}
