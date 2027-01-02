import { HISTORY_PAGE } from '#features/manage-agent/model/agent.js'

export function olderHistoryBefore(page: readonly { version: number }[]): number | undefined {
  if (page.length < HISTORY_PAGE) return undefined
  const oldest = Math.min(...page.map((version) => version.version))
  return oldest > 1 ? oldest : undefined
}

export function olderHistoryCursors(
  first: readonly { version: number }[],
  read: (before: number) => readonly { version: number }[] | undefined,
  count: number,
): number[] {
  const cursors: number[] = []
  let page: readonly { version: number }[] | undefined = first
  while (cursors.length < count && page !== undefined) {
    const before = olderHistoryBefore(page)
    if (before === undefined) break
    cursors.push(before)
    page = read(before)
  }
  return cursors
}
