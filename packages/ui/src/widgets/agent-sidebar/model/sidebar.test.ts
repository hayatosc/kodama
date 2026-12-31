import { describe, expect, test } from 'vite-plus/test'
import {
  splitName,
  groupAgents,
  formatRelativeTime,
  formatUnread,
  sortAgents,
  sortWorkspaces,
  type SidebarAgent,
} from './sidebar.js'

const now = new Date(2026, 10, 25, 9, 30)
const ago = (minutes: number) => new Date(now.getTime() - minutes * 60_000).toISOString()

function agent(name: string, extra: Partial<SidebarAgent>): SidebarAgent {
  return {
    agentId: name,
    displayName: name,
    kind: 'working',
    status: 'live',
    avatar: { color: 'violet', plumage: 'capped', accessory: 'none', pose: 'idle' },
    latest: '',
    latestAt: ago(60),
    unread: 0,
    ...extra,
  }
}

test('keeps distinguishing suffixes and complete emoji when truncating names', () => {
  expect(splitName('海外事業部・週次売上レポート（東京）').end).toBe('（東京）')
  expect(splitName('開発チーム担当者👩🏽‍💻東京組').end).toBe('👩🏽‍💻東京組')
  expect(splitName('👩🏽‍💻 Priya')).toEqual({ start: '👩🏽‍💻 Priya', end: '' })
  expect(splitName('نور الهدى عبد الرحمن')).toEqual({ start: 'نور الهدى عبد الرحمن', end: '' })
})

test('shows each conversation once and keeps all results together during search', () => {
  const rows = [
    agent('new', { unread: 1 }),
    agent('read', {}),
    agent('both', { unread: 3, awaitingReply: true }),
  ]
  const groups = groupAgents(rows, false)
  expect(groups.map((group) => [group.label, group.rows.map((row) => row.agentId)])).toEqual([
    ['確認待ち', ['both']],
    ['未読', ['new']],
    ['その他', ['read']],
  ])
  expect(groupAgents(rows, true)).toEqual([{ id: 'all', label: 'すべて', rows }])
  expect(groupAgents([], false)).toEqual([])
})

describe('sortAgents', () => {
  test('puts pinned agents first, then running ones, then the most recent', () => {
    const sorted = sortAgents([
      agent('old', { latestAt: ago(600) }),
      agent('recent', { latestAt: ago(5) }),
      agent('running', { status: 'running', latestAt: ago(300) }),
      agent('pinned', { pinned: true, latestAt: ago(9000) }),
    ])
    expect(sorted.map((item) => item.displayName)).toEqual(['pinned', 'running', 'recent', 'old'])
  })
})

describe('formatRelativeTime', () => {
  test('writes minutes, hours, yesterday, days, then the date', () => {
    expect(formatRelativeTime(new Date(2023, 10, 26).toISOString(), now)).toBe('2023/11/26')
    expect(formatRelativeTime(ago(0), now)).toBe('今')
    expect(formatRelativeTime(ago(12), now)).toBe('12分')
    expect(formatRelativeTime(ago(185), now)).toBe('3時間')
    expect(formatRelativeTime(new Date(2026, 10, 24, 22, 0).toISOString(), now)).toBe('昨日')
    expect(formatRelativeTime(new Date(2026, 10, 22, 12, 0).toISOString(), now)).toBe('3日')
    expect(formatRelativeTime(new Date(2026, 9, 28, 12, 0).toISOString(), now)).toBe('10/28')
  })
})

describe('formatUnread', () => {
  test('caps the count at 99+', () => {
    expect(formatUnread(2)).toBe('2')
    expect(formatUnread(99)).toBe('99')
    expect(formatUnread(100)).toBe('99+')
  })
})

describe('sortWorkspaces', () => {
  test('puts pinned workspaces first, then waiting, working and recent ones', () => {
    const workspace = (workspaceId: string, extra: Record<string, unknown>) => ({
      workspaceId,
      name: workspaceId,
      status: 'active' as const,
      unread: 0,
      working: false,
      updatedAt: ago(60),
      members: [],
      ...extra,
    })
    const sorted = sortWorkspaces([
      workspace('old', { updatedAt: ago(600) }),
      workspace('working', { working: true, updatedAt: ago(300) }),
      workspace('pinned', { pinned: true, updatedAt: ago(9000) }),
      workspace('waiting', { awaitingReply: true, updatedAt: ago(9000) }),
      workspace('recent', { updatedAt: ago(5) }),
    ])
    expect(sorted.map((item) => item.name)).toEqual([
      'pinned',
      'waiting',
      'working',
      'recent',
      'old',
    ])
  })
})
