import type { AgentEvent, HandoffView } from '@kodama/agents/protocol'

const HANDOFF_REQUEST_BATCH_SIZE = 20

function chunk(requestIds: readonly string[]): string[][] {
  const batches: string[][] = []
  for (let index = 0; index < requestIds.length; index += HANDOFF_REQUEST_BATCH_SIZE) {
    batches.push(requestIds.slice(index, index + HANDOFF_REQUEST_BATCH_SIZE))
  }
  return batches
}

export function createHandoffRequestBatches() {
  let owner = ''
  let batches: string[][] = []
  return (agentId: string, requestIds: readonly string[]): string[][] => {
    const ids = [...new Set(requestIds)]
    const previous = batches.flat()
    const first = previous[0]
    const start = first === undefined ? -1 : ids.indexOf(first)
    if (owner === agentId && start >= 0 && previous.every((id, i) => ids[start + i] === id)) {
      const appended = ids.slice(start + previous.length)
      if (appended.length) {
        const latest = [...(batches.at(-1) ?? []), ...appended]
        batches = [...batches.slice(0, -1), ...chunk(latest)]
      }
      if (start > 0) batches = [...chunk(ids.slice(0, start)), ...batches]
    } else {
      batches = chunk(ids)
    }
    owner = agentId
    return batches
  }
}

export type HandoffRevisions = { latest: number; earlier: number }

export function nextHandoffRevisions(
  current: HandoffRevisions = { latest: 0, earlier: 0 },
  event: AgentEvent,
): HandoffRevisions {
  const next = current.latest + 1
  if (
    event.type === 'snapshot' ||
    (event.type === 'tool_execution_end' &&
      (event.toolName === 'propose_handoff' || event.toolName === 'confirm_handoff'))
  )
    return { earlier: next, latest: next + 1 }
  if (
    event.type === 'run_start' ||
    event.type === 'run_end' ||
    event.type === 'entry_appended' ||
    event.type === 'message_end'
  )
    return { ...current, latest: next }
  return current
}

export interface HandoffQueryLike {
  current?: readonly HandoffView[] | undefined
}

export function handoffQueriesForRequests<Q>(
  agentId: string,
  batches: readonly string[][],
  revisions: HandoffRevisions | undefined,
  query: (input: { agentId: string; requestIds: string[]; revision: number }) => Q,
): Q[] {
  return batches.map((requestIds, index) => {
    const revision = index === batches.length - 1 ? revisions?.latest : revisions?.earlier
    return query({ agentId, requestIds, revision: revision ?? 0 })
  })
}

export function canRetryRewrite(
  requestId: string | undefined,
  batches: readonly string[][],
  queries: readonly HandoffQueryLike[],
): boolean {
  if (!requestId) return false
  const index = batches.findIndex((batch) => batch.includes(requestId))
  const receipts = queries[index]?.current
  return receipts !== undefined && !receipts.some((item) => item.sourceRequestId === requestId)
}

export function groupHandoffQueries(
  queries: readonly HandoffQueryLike[],
): Map<string, HandoffView[]> {
  const groups = new Map<string, HandoffView[]>()
  for (const query of queries) {
    for (const handoff of query.current ?? []) {
      const group = groups.get(handoff.sourceRequestId) ?? []
      group.push(handoff)
      groups.set(handoff.sourceRequestId, group)
    }
  }
  return groups
}

/** Groups cards per request, keeping an agent's last cards while a changed query still loads. */
export function createHandoffGroups() {
  let owner = ''
  let last = new Map<string, HandoffView[]>()

  return (
    agentId: string,
    batches: readonly string[][],
    queries: readonly HandoffQueryLike[],
  ): Map<string, HandoffView[]> => {
    if (agentId !== owner) last = new Map()
    owner = agentId
    const groups = groupHandoffQueries(queries)
    for (const [index, batch] of batches.entries()) {
      if (queries[index]?.current !== undefined) continue
      for (const requestId of batch) {
        const kept = last.get(requestId)
        if (kept !== undefined) groups.set(requestId, kept)
      }
    }
    last = groups
    return groups
  }
}
