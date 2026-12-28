import type { AgentLive } from './transcript.js'
import type { HandoffView } from '@kodama/agents/protocol'

const HANDOFF_REQUEST_BATCH_SIZE = 20

const HANDOFF_WRITERS = new Set(['propose_handoff', 'confirm_handoff'])

/** Changes when an agent's hand-over call starts and again when it can no longer change anything. */
export function handoffRevision({
  items,
  tools,
  running,
}: Pick<AgentLive, 'items' | 'tools' | 'running'>): number {
  return items.reduce((revision, item) => {
    if (item.kind !== 'tool' || !HANDOFF_WRITERS.has(item.name)) return revision
    const state = tools[item.toolCallId]?.state
    const settled = !running || state === 'done' || state === 'error'
    return revision + (settled ? 2 : 1)
  }, 0)
}

export function handoffRequestBatches(requestIds: readonly string[]): string[][] {
  const unique = [...new Set(requestIds)]
  const batches: string[][] = []
  for (let index = 0; index < unique.length; index += HANDOFF_REQUEST_BATCH_SIZE) {
    batches.push(unique.slice(index, index + HANDOFF_REQUEST_BATCH_SIZE))
  }
  return batches
}

export interface HandoffQueryLike {
  current?: readonly HandoffView[] | undefined
}

export function handoffQueriesForRequests<Q>(
  agentId: string,
  requestIds: readonly string[],
  revision: number,
  query: (input: { agentId: string; requestIds: string[]; revision: number }) => Q,
): Q[] {
  return handoffRequestBatches(requestIds).map((batch) =>
    query({ agentId, requestIds: batch, revision }),
  )
}

export function canRetryRewrite(
  requestId: string | undefined,
  requestIds: readonly string[],
  queries: readonly HandoffQueryLike[],
): boolean {
  if (!requestId) return false
  const index = handoffRequestBatches(requestIds).findIndex((batch) => batch.includes(requestId))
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
    requestIds: readonly string[],
    queries: readonly HandoffQueryLike[],
  ): Map<string, HandoffView[]> => {
    if (agentId !== owner) last = new Map()
    owner = agentId
    const groups = groupHandoffQueries(queries)
    for (const [index, batch] of handoffRequestBatches(requestIds).entries()) {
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
