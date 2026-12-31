import type { WorkStatus } from '@kodama/agents/protocol'

export const WORK_STATUS_LABELS: Record<WorkStatus, string> = {
  queued: '待機中',
  running: '進行中',
  waiting_input: '質問あり',
  waiting_approval: '承認待ち',
  paused: '一時停止',
  completed: '完了',
  failed: '失敗',
  cancelled: '中止',
}

export function awaitsOperator(status: WorkStatus): boolean {
  return status === 'waiting_input' || status === 'waiting_approval'
}
