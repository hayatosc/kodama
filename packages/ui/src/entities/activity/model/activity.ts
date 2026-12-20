import { calendarDaysBetween } from '#shared/lib/dates.js'
import { formatToolDisplayName, mcpFailureWords, type McpToolDisplayMap } from '#shared/lib/mcp.js'
import type { AgentSummary, CompletionOutcome, NotificationItem } from '@kodama/agents/protocol'

export type ActivitySource = NotificationItem['source'] | 'run'

export type ActivityItem = {
  id: string
  at: string
  source: ActivitySource
  outcome?: CompletionOutcome
  summary: string
  unread?: boolean
  active?: boolean
}

export const ACTIVITY_SOURCE_WORDS: Record<ActivitySource, string> = {
  contact: '依頼',
  schedule: '予約',
  approval: '承認',
  outbox: '通知',
  mcp: 'MCP',
  run: '実行中',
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
  if (source === 'schedule' && summary.startsWith('Scheduled execution '))
    return '予約したタスクの実行'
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

export function activityOf(
  notification: NotificationItem,
  labels: ActivityLabels = {},
): ActivityItem {
  return {
    id: `n${notification.seq}`,
    at: new Date(notification.createdAt).toISOString(),
    source: notification.source,
    outcome: notification.outcome,
    summary: activitySummary(notification, labels),
    unread: notification.readAt === null,
  }
}

export function formatActivityTime(at: string, now: Date): string {
  const time = new Date(at)
  const days = calendarDaysBetween(time, now)
  if (days === 0) {
    return `${String(time.getHours()).padStart(2, '0')}:${String(time.getMinutes()).padStart(2, '0')}`
  }
  if (days === 1) return '昨日'
  return `${time.getMonth() + 1}/${time.getDate()}`
}
