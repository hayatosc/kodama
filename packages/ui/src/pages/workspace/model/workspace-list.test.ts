import { describe, expect, test } from 'vite-plus/test'
import {
  mergeWorkspaceLists,
  replaceWorkspaceOverrides,
  upsertWorkspaceOverride,
} from './workspace-list.js'
import type { WorkspaceSummary } from '@kodama/agents/protocol'

function summary(revision: number, unreadCount = 0): WorkspaceSummary {
  return {
    workspaceId: '01915945-42bc-7579-a70c-566f8273dabe',
    name: `Room ${revision}`,
    status: 'active',
    members: [],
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
})
