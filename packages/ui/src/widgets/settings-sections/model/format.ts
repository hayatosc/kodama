import type { UsageGroup, UsageTotals } from '@kodama/agents/protocol'

const pad = (value: number) => String(value).padStart(2, '0')

export function formatTime(at: number | null | undefined): string {
  if (at === null || at === undefined) return '—'
  const time = new Date(at)
  return `${time.getFullYear()}-${pad(time.getMonth() + 1)}-${pad(time.getDate())} ${pad(time.getHours())}:${pad(time.getMinutes())}`
}

const lowerBoundUsd = (digits: number) =>
  new Intl.NumberFormat('en-US', {
    style: 'currency',
    currency: 'USD',
    useGrouping: false,
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
    roundingMode: 'floor',
  })
const centLowerBound = lowerBoundUsd(2)
const subCentLowerBound = lowerBoundUsd(4)

export function formatUsd(amount: number, lowerBound = false): string {
  const subCent = amount < 0.01 && amount > 0
  if (lowerBound) return (subCent ? subCentLowerBound : centLowerBound).format(amount)
  return `$${amount.toFixed(subCent ? 4 : 2)}`
}

export function usageAmount(
  group: Pick<UsageGroup, 'unknown' | 'reported' | 'partial'>,
  pick: (totals: UsageTotals) => number,
  format: (value: number, lowerBound: boolean) => string,
): string {
  const measured = group.reported.attempts + group.partial.attempts
  if (measured === 0 && group.unknown > 0) return '不明'
  const lowerBound = group.partial.attempts > 0 || group.unknown > 0
  const value = format(pick(group.reported) + pick(group.partial), lowerBound)
  return lowerBound ? `${value} 以上` : value
}
