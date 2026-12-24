import { describe, expect, it } from 'vite-plus/test'
import { vi } from 'vite-plus/test'
import {
  groupHandoffQueries,
  handoffQueriesForRequests,
  handoffRequestBatches,
} from './handoff-requests.js'
import type { HandoffView } from '@kodama/agents/protocol'

describe('handoff request batching', () => {
  it('keeps the 21st and 201st displayed requests in bounded batches', () => {
    const ids = Array.from({ length: 205 }, (_, index) => `request-${index + 1}`)
    const batches = handoffRequestBatches(ids)
    expect(batches.every((batch) => batch.length <= 20)).toBe(true)
    expect(batches.flat()).toEqual(ids)
    expect(batches[1]).toContain('request-21')
    expect(batches[10]).toContain('request-201')
    expect(new Set(batches.flat()).size).toBe(205)
  })
})

it('calls the query per bounded batch and groups multiple cards for one request', () => {
  const ids = Array.from({ length: 205 }, (_, index) => `request-${index + 1}`)
  const duplicated = [...ids, 'request-1', 'request-21', 'request-201']
  const base = (requestId: string, suffix: string): HandoffView => ({
    handoffKey: `handoff-${requestId}-${suffix}`,
    state: 'proposed',
    action: 'send',
    sourceAgentId: 'agent-x',
    sourceRequestId: requestId,
    sourceSubmissionIds: [requestId],
    mainAgentId: 'agent-x',
    mainGeneration: 1,
    candidateWorkspaceIds: [],
    requestText: '本文',
    revision: 1,
    createdAt: 1,
    updatedAt: 1,
  })
  const query = vi.fn((input: { agentId: string; requestIds: string[]; revision: number }) => ({
    current: input.requestIds.includes('request-1')
      ? [base('request-1', 'a'), base('request-1', 'b')]
      : input.requestIds.includes('request-21')
        ? [base('request-21', 'a')]
        : input.requestIds.includes('request-201')
          ? [base('request-201', 'a')]
          : [],
  }))
  const queries = handoffQueriesForRequests('agent-x', duplicated, 7, query)
  expect(query).toHaveBeenCalledTimes(11)
  for (const call of query.mock.calls) {
    expect(call[0].agentId).toBe('agent-x')
    expect(call[0].revision).toBe(7)
    expect(call[0].requestIds.length).toBeLessThanOrEqual(20)
  }
  expect(query.mock.calls[1]?.[0].requestIds).toContain('request-21')
  expect(query.mock.calls[10]?.[0].requestIds).toContain('request-201')
  expect(query.mock.calls[10]?.[0].requestIds).toHaveLength(5)
  expect(queries).toHaveLength(11)
  const groups = groupHandoffQueries(queries)
  expect(groups.get('request-1')?.map((item) => item.handoffKey)).toEqual([
    'handoff-request-1-a',
    'handoff-request-1-b',
  ])
  expect(groups.get('request-21')).toHaveLength(1)
  expect(groups.get('request-201')).toHaveLength(1)
})
