import { describe, expect, test } from 'vite-plus/test'
import {
  mergeWorkspaceLists,
  replaceWorkspaceOverrides,
  upsertWorkspaceOverride,
  waitingWorkspacesFromSummaries,
} from './workspace-list.js'
import type { WorkspaceMemberView, WorkspaceSummary } from '@kodama/agents/protocol'

function member(displayName: string): WorkspaceMemberView {
  return {
    agentId: '01915945-42bc-7579-a70c-566f8273dabf',
    displayName,
    status: 'active',
    participation: 'normal',
  }
}

function summary(revision: number, unreadCount = 0, displayName = 'Research'): WorkspaceSummary {
  return {
    workspaceId: '01915945-42bc-7579-a70c-566f8273dabe',
    name: `Room ${revision}`,
    status: 'active',
    members: [member(displayName)],
    revision,
    lastMessageSeq: unreadCount,
    unreadCount,
    working: false,
    createdAt: 1,
    updatedAt: revision,
  }
}

describe('workspace sidebar summaries', () => {
  test('ignores an older summary against overrides and registry rows', () => {
    const current = summary(3, 1)
    expect(upsertWorkspaceOverride({ [current.workspaceId]: current }, summary(2, 9))).toEqual({
      [current.workspaceId]: current,
    })
    expect(upsertWorkspaceOverride({}, summary(2), [current])).toEqual({
      [current.workspaceId]: current,
    })
  })

  test('keeps newer overrides when a delayed list arrives', () => {
    const current = summary(4, 2)
    expect(replaceWorkspaceOverrides({ [current.workspaceId]: current }, [summary(3, 0)])).toEqual({
      [current.workspaceId]: current,
    })
  })

  test('merges registry rows with newer override revisions', () => {
    expect(mergeWorkspaceLists([summary(1)], { [summary(2).workspaceId]: summary(2) })).toEqual([
      summary(2),
    ])
    expect(mergeWorkspaceLists([summary(3)], { [summary(2).workspaceId]: summary(2) })).toEqual([
      summary(3),
    ])
  })

  test('compares incoming summaries with both overrides and registry rows', () => {
    const current = summary(1, 1)
    const registry = summary(3, 1)
    expect(
      upsertWorkspaceOverride({ [current.workspaceId]: current }, summary(2, 9), [registry]),
    ).toEqual({ [current.workspaceId]: registry })
    expect(
      upsertWorkspaceOverride({ [current.workspaceId]: current }, summary(4, 9), [registry]),
    ).toEqual({ [current.workspaceId]: summary(4, 9) })
  })

  test('uses current member profiles over a delayed stale summary at the same revision', () => {
    const old = summary(1, 0, 'Old')
    const renamed = summary(1, 0, 'Renamed')
    const result = upsertWorkspaceOverride(
      { [old.workspaceId]: renamed },
      old,
      [renamed],
      [member('Renamed')],
    )
    expect(result[old.workspaceId]?.members[0]?.displayName).toBe('Renamed')
  })

  test('keeps a live renamed member profile over an older registry row', () => {
    const old = summary(1, 0, 'Old')
    const renamed = summary(1, 0, 'Renamed')
    const result = upsertWorkspaceOverride(
      { [old.workspaceId]: old },
      renamed,
      [old],
      [member('Renamed')],
    )
    expect(result[old.workspaceId]?.members[0]?.displayName).toBe('Renamed')
  })
})

describe('waiting workspaces from live summaries', () => {
  test('keeps more than ten waiting rooms and updates when work finishes', () => {
    const summaries = Array.from({ length: 11 }, (_, index) => ({
      workspaceId: `w-${index + 1}`,
      name: `ルーム${index + 1}`,
      status: 'active' as const,
      members: [],
      revision: 1,
      lastMessageSeq: index + 1,
      unreadCount: 0,
      working: true,
      createdAt: 1,
      updatedAt: 1,
    }))
    const waiting = waitingWorkspacesFromSummaries(summaries)
    expect(waiting).toHaveLength(11)
    expect(waiting.at(-1)?.workspaceId).toBe('w-11')
    const finished = summaries.map((item) =>
      item.workspaceId === 'w-11' ? { ...item, working: false, unreadCount: 0 } : item,
    )
    expect(waitingWorkspacesFromSummaries(finished)).toHaveLength(10)
    expect(waitingWorkspacesFromSummaries(finished, ['w-11'])).toHaveLength(11)
    const unread = summaries.map((item) => ({ ...item, working: false, unreadCount: 1 }))
    expect(waitingWorkspacesFromSummaries(unread)).toHaveLength(11)
  })
})
