import type { HandoffView } from '@kodama/agents/protocol'

const HANDOFF_REQUEST_BATCH_SIZE = 20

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
