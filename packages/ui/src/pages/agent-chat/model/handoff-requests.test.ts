import { describe, expect, it } from 'vite-plus/test'
import { vi } from 'vite-plus/test'
import { event, userEntry } from '#testing/events.js'
import {
  canRetryRewrite,
  createHandoffGroups,
  createHandoffRequestBatches,
  groupHandoffQueries,
  handoffQueriesForRequests,
  nextHandoffRevisions,
} from './handoff-requests.js'
import type { HandoffView } from '@kodama/agents/protocol'

describe('handoff request batching', () => {
  it('keeps the 21st and 201st displayed requests in bounded batches', () => {
    const ids = Array.from({ length: 205 }, (_, index) => `request-${index + 1}`)
    const batches = createHandoffRequestBatches()('agent-x', ids)
    expect(batches.every((batch) => batch.length <= 20)).toBe(true)
    expect(batches.flat()).toEqual(ids)
    expect(batches[1]).toContain('request-21')
    expect(batches[10]).toContain('request-201')
    expect(new Set(batches.flat()).size).toBe(205)
  })

  it('only adds new receipt keys across uneven history pages and keeps retry checks aligned', () => {
    const batch = createHandoffRequestBatches()
    const ids = Array.from({ length: 500 }, (_, index) => `request-${index}`)
    const revision = nextHandoffRevisions(undefined, event.snapshot([]))
    const keys = (requests: string[][]) =>
      handoffQueriesForRequests('agent-x', requests, revision, (input) => JSON.stringify(input))
    const initial = keys(batch('agent-x', ids.slice(23)))
    const first = keys(batch('agent-x', ids.slice(2)))
    expect(first.slice(2)).toEqual(initial)
    const all = batch('agent-x', ids)
    expect(keys(all).slice(1)).toEqual(first)
    expect(batch('agent-x', ids)).toBe(all)
    expect(all.flat()).toEqual(ids)
    const queries = all.map((_, index) => ({ current: index === 2 ? undefined : [] }))
    expect(canRetryRewrite('request-22', all, queries)).toBe(false)
    expect(canRetryRewrite('request-23', all, queries)).toBe(true)
  })

  it('extends only the live batch and rebuilds on replacement or agent change', () => {
    const batch = createHandoffRequestBatches()
    batch('agent-x', ['b'])
    expect(batch('agent-x', ['a', 'b'])).toEqual([['a'], ['b']])
    expect(batch('agent-x', ['a', 'b', 'c'])).toEqual([['a'], ['b', 'c']])
    expect(batch('agent-x', ['c', 'd'])).toEqual([['c', 'd']])
    expect(batch('agent-y', ['b', 'c', 'd'])).toEqual([['b', 'c', 'd']])
  })

  it('does not reuse an old live key when a full batch becomes history', () => {
    const batch = createHandoffRequestBatches()
    const ids = Array.from({ length: 20 }, (_, index) => `request-${index}`)
    const initial = nextHandoffRevisions(undefined, event.snapshot([]))
    const next = nextHandoffRevisions(initial, event.runStart())
    const before = handoffQueriesForRequests(
      'agent-x',
      batch('agent-x', ids),
      initial,
      (input) => input,
    )
    const after = handoffQueriesForRequests(
      'agent-x',
      batch('agent-x', [...ids, 'new']),
      next,
      (input) => input,
    )
    expect(after[0]?.requestIds).toEqual(before[0]?.requestIds)
    expect(after[0]?.revision).not.toBe(before[0]?.revision)
  })

  it('refreshes only the latest batch on ordinary turns and all batches on handoff writes or reconnect', () => {
    const batches = [['older'], ['latest']]
    const snapshot = event.snapshot([userEntry(20, 'now')], { earlier: true })
    const initial = nextHandoffRevisions(undefined, snapshot)
    const keys = (revisions: typeof initial) =>
      handoffQueriesForRequests('agent-x', batches, revisions, (input) => input.revision)
    const running = nextHandoffRevisions(initial, event.runStart())
    const appended = nextHandoffRevisions(running, event.entry(userEntry(21, 'later')))
    const ended = nextHandoffRevisions(appended, event.runEnd())
    expect(keys(running)).toEqual([initial.earlier, running.latest])
    expect(keys(appended)).toEqual([initial.earlier, appended.latest])
    expect(keys(ended)).toEqual([initial.earlier, ended.latest])
    expect(new Set([initial.latest, running.latest, appended.latest, ended.latest]).size).toBe(4)
    expect(nextHandoffRevisions(running, event.text('delta'))).toBe(running)
    for (const change of [
      snapshot,
      event.toolEnd('a', 'propose_handoff'),
      event.toolEnd('b', 'confirm_handoff'),
    ]) {
      const refreshed = keys(nextHandoffRevisions(ended, change))
      expect(refreshed.every((revision) => revision > ended.latest)).toBe(true)
    }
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
  const batches = createHandoffRequestBatches()('agent-x', duplicated)
  const queries = handoffQueriesForRequests('agent-x', batches, { latest: 7, earlier: 7 }, query)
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
  expect(canRetryRewrite('request-201', batches, queries)).toBe(false)
  expect(canRetryRewrite('request-201', batches, queries.slice(0, 10))).toBe(false)
  expect(canRetryRewrite('request-202', batches, queries)).toBe(true)
})

it('keeps cards while a changed query loads and drops them once it answers or the agent changes', () => {
  const card: HandoffView = {
    handoffKey: 'handoff-1',
    state: 'proposed',
    action: 'send',
    sourceAgentId: 'agent-x',
    sourceRequestId: 'request-1',
    sourceSubmissionIds: ['request-1'],
    mainAgentId: 'agent-x',
    mainGeneration: 1,
    candidateWorkspaceIds: [],
    requestText: '本文',
    revision: 1,
    createdAt: 1,
    updatedAt: 1,
  }
  const groups = createHandoffGroups()
  groups('agent-x', [['request-1']], [{ current: [card] }])
  const loading = [{ current: undefined }]
  expect(groups('agent-x', [['request-1', 'request-2']], loading).get('request-1')).toEqual([card])
  expect(groups('agent-x', [['request-1', 'request-2']], loading).get('request-1')).toEqual([card])
  expect(groups('agent-x', [['request-1']], [{ current: [] }]).size).toBe(0)
  groups('agent-x', [['request-1']], [{ current: [card] }])
  expect(groups('agent-y', [['request-1']], loading).size).toBe(0)
})

import { finishHandoffAction } from './handoff-confirm.js'

describe('finishHandoffAction', () => {
  it('navigates immediately even when an older receipt refresh stays pending or fails', async () => {
    const pending = Promise.withResolvers<void>()
    let navigated = ''
    let refreshFailed = false
    const refresh = () => {
      const task = pending.promise.catch(() => {
        refreshFailed = true
      })
      return task
    }
    const action = finishHandoffAction({
      confirmed: {
        handoffKey: 'handoff-1',
        state: 'sent',
        action: 'send',
        sourceAgentId: 'agent-1',
        sourceRequestId: 'request-1',
        sourceSubmissionIds: ['request-1'],
        mainAgentId: 'agent-1',
        mainGeneration: 1,
        candidateWorkspaceIds: ['ws-1'],
        selectedWorkspaceId: 'ws-1',
        requestText: '続きを投稿',
        resultWorkspaceId: 'ws-1',
        resultMessageId: 'message-1',
        destinationLink: '/workspaces/ws-1?message=message-1',
        revision: 2,
        createdAt: 1,
        updatedAt: 2,
      },
      agentId: 'agent-1',
      requestId: 'request-1',
      stillOnConversation: () => true,
      navigate: async (link) => {
        navigated = link
      },
      refresh,
    })
    await action
    expect(navigated).toBe('/workspaces/ws-1?message=message-1')
    pending.reject(new Error('older batch failed'))
    await Promise.resolve()
    await Promise.resolve()
    expect(refreshFailed).toBe(true)
  })

  it.each([
    { active: false, needsMemberSelection: false },
    { active: true, needsMemberSelection: true },
  ])('keeps the receipt without navigating for %o', async ({ active, needsMemberSelection }) => {
    let navigated = false
    let refreshed = false
    await finishHandoffAction({
      confirmed: {
        handoffKey: 'handoff-2',
        state: 'sent',
        needsMemberSelection,
        action: 'send',
        sourceAgentId: 'agent-1',
        sourceRequestId: 'request-2',
        sourceSubmissionIds: ['request-2'],
        mainAgentId: 'agent-1',
        mainGeneration: 1,
        candidateWorkspaceIds: ['ws-1'],
        selectedWorkspaceId: 'ws-1',
        requestText: '続きを投稿',
        destinationLink: '/workspaces/ws-1?message=message-2',
        revision: 2,
        createdAt: 1,
        updatedAt: 2,
      },
      agentId: 'agent-1',
      requestId: 'request-2',
      stillOnConversation: () => active,
      navigate: async () => {
        navigated = true
      },
      refresh: async () => {
        refreshed = true
      },
    })
    expect(navigated).toBe(false)
    expect(refreshed).toBe(true)
  })
})

import { mergeHandoffOverrides } from './handoff-confirm.js'

describe('mergeHandoffOverrides', () => {
  const proposed = {
    handoffKey: 'handoff-1',
    state: 'proposed' as const,
    action: 'open' as const,
    sourceAgentId: 'agent-1',
    sourceRequestId: 'request-1',
    sourceSubmissionIds: ['request-1'],
    mainAgentId: 'agent-1',
    mainGeneration: 1,
    candidateWorkspaceIds: ['ws-1'],
    selectedWorkspaceId: 'ws-1',
    requestText: '続ける',
    revision: 1,
    createdAt: 1,
    updatedAt: 1,
  }
  it('keeps dismissed state against stale cached items and ignores other conversations', () => {
    const dismissed = { ...proposed, state: 'dismissed' as const, revision: 2 }
    expect(
      mergeHandoffOverrides('agent-1', 'request-1', [proposed], { 'handoff-1': dismissed }),
    ).toEqual([dismissed])
    expect(
      mergeHandoffOverrides('agent-2', 'request-1', [proposed], { 'handoff-1': dismissed }),
    ).toEqual([proposed])
    expect(
      mergeHandoffOverrides('agent-1', 'request-2', [proposed], { 'handoff-1': dismissed }),
    ).toEqual([proposed])
    const newer = { ...proposed, requestText: '新しい依頼', revision: 3 }
    expect(
      mergeHandoffOverrides('agent-1', 'request-1', [newer], { 'handoff-1': dismissed }),
    ).toEqual([newer])
  })
})
