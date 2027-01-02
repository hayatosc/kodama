import { validate } from 'uuid'
import type { UsageGroup, UsageQuery, UsageReport } from '@kodama/agents/protocol'

export function usageFreshness(
  reports: readonly (UsageReport | undefined)[],
): UsageReport['freshness'] | undefined {
  let worst: UsageReport['freshness'] | undefined
  let oldest: number | null = null
  for (const report of reports) {
    const freshness = report?.freshness
    if (!freshness?.incomplete) continue
    if (!worst || freshness.pendingSources > worst.pendingSources) worst = freshness
    const at = freshness.oldestCheckedAt
    if (at !== null && (oldest === null || at < oldest)) oldest = at
  }
  return worst && { ...worst, oldestCheckedAt: oldest }
}

function utcDate(now: Date, days: number): string {
  return new Date(now.getTime() - days * 86_400_000).toISOString().slice(0, 10)
}

export const USAGE_RANGE_PRESETS = [
  { id: '7d', label: '直近7日', days: 7 },
  { id: '30d', label: '直近30日', days: 30 },
  { id: '90d', label: '直近90日', days: 90 },
] as const

export function usageRangeDays(now: Date, days: number): Pick<UsageQuery, 'from' | 'to'> {
  return { from: utcDate(now, days - 1), to: utcDate(now, -1) }
}

export function defaultUsageRange(now: Date): Pick<UsageQuery, 'from' | 'to'> {
  return usageRangeDays(now, 30)
}

export function usageLabel(
  group: Pick<UsageGroup, 'key'>,
  names: ReadonlyMap<string, string>,
  unresolvedLabel = '削除済み',
): string {
  let parts: unknown
  try {
    parts = JSON.parse(group.key)
  } catch {
    return group.key
  }
  if (!Array.isArray(parts)) return group.key
  return parts
    .map((part) =>
      part === null
        ? '（なし）'
        : typeof part === 'string'
          ? (names.get(part) ?? (validate(part) ? unresolvedLabel : part))
          : String(part),
    )
    .join(' / ')
}
