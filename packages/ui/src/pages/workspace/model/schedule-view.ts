import { joinFacts } from '#shared/lib/facts.js'
import { isRecord } from '#shared/lib/record.js'
import { formatRule } from '#shared/lib/schedule.js'
import type { ScheduleRule } from '@kodama/agents/protocol'

const states = new Map([
  ['active', '予約済み'],
  ['paused', '停止中'],
  ['updated', '予約を変更しました'],
  ['completed', '実行済み'],
  ['cancelled', '取り消し済み'],
  ['failed', '実行に失敗しました'],
  ['not_found', '予約が見つかりません'],
])

const DAYS_OFF = ['skip_holidays', 'previous_workday', 'next_workday'] as const

export function scheduleRule(value: unknown): ScheduleRule | undefined {
  if (
    !isRecord(value) ||
    typeof value.start !== 'number' ||
    !Number.isFinite(new Date(value.start).getTime())
  )
    return undefined
  const { kind, start, every, expression, timezone } = value
  const end = typeof value.end === 'number' && { end: value.end }
  const daysOff = DAYS_OFF.find((one) => one === (value.daysOff ?? value.days_off))
  if (kind === 'once') return { kind, start }
  if (kind === 'interval' && typeof every === 'number' && every > 0)
    return { kind, start, every, ...end }
  if (kind === 'cron' && typeof expression === 'string' && typeof timezone === 'string')
    return {
      kind,
      start,
      expression,
      timezone,
      ...(daysOff && { daysOff }),
      ...end,
    }
  return undefined
}

function scheduleLine(task: Record<string, unknown>): string {
  const rule = scheduleRule(task.rule ?? task.schedule)
  const state = typeof task.state === 'string' ? states.get(task.state) : undefined
  const title = typeof task.title === 'string' ? task.title : task.instruction
  return joinFacts([state, rule && formatRule(rule), typeof title === 'string' && title])
}

export function changedTime(receipt: Record<string, unknown> | undefined): string {
  const rule = isRecord(receipt?.task)
    ? scheduleRule(receipt.task.rule ?? receipt.task.schedule)
    : undefined
  return rule ? formatRule(rule) : ''
}

export function scheduleResult(receipt: Record<string, unknown> | undefined): string {
  const missing = '予約の状態を確認できません'
  if (!receipt) return missing
  if (Array.isArray(receipt.tasks)) {
    const rows = receipt.tasks.filter(isRecord).map(scheduleLine).filter(Boolean)
    if (receipt.nextCursor) rows.push('次のページがあります')
    return rows.join('\n') || '予約はありません'
  }
  if (isRecord(receipt.task)) return scheduleLine(receipt.task) || missing
  if (typeof receipt.status !== 'string') return scheduleLine(receipt) || missing
  const status = states.get(receipt.status) ?? missing
  return receipt.tooLateForCurrent === true ? `${status}\n開始済みの実行は取り消せません` : status
}
