import { fn } from 'storybook/test'
import { researchId, workspaceId } from './fixtures.js'
import type { WorkspaceMemoryPage } from '@kodama/agents/protocol'

const memoryPage: WorkspaceMemoryPage = {
  memories: [
    {
      memoryId: 'mem-room-1',
      scope: `workspace:${workspaceId}`,
      scopeKind: 'workspace',
      kind: 'instruction',
      content: 'この比較では企業向け専用製品を除外する。',
      origin: 'extraction',
      importance: 0.8,
      pinned: false,
      required: false,
      overrides: false,
      observedAt: 1,
      createdAt: 1,
      revision: 1,
      source: {
        kind: 'workspace',
        id: workspaceId,
        entries: { from: 1, to: 2 },
        actorKind: 'operator',
        mentions: [researchId],
        everyone: false,
        replyToMessageId: null,
        available: true,
      },
    },
    {
      memoryId: 'mem-shared-1',
      scope: 'shared:global',
      scopeKind: 'shared',
      kind: 'instruction',
      content: 'チーム全体のレポートは日本語で書く。',
      origin: 'extraction',
      importance: 0.9,
      pinned: false,
      required: false,
      overrides: false,
      observedAt: 1,
      createdAt: 1,
      revision: 1,
      source: {
        kind: 'workspace',
        id: workspaceId,
        entries: { from: 1, to: 1 },
        actorKind: 'operator',
        mentions: [],
        everyone: true,
        replyToMessageId: null,
        available: true,
      },
    },
    {
      memoryId: 'mem-agent-1',
      scope: `agent:${researchId}`,
      scopeKind: 'agent',
      kind: 'fact',
      content: 'レポートは箇条書きで簡潔に書く。',
      origin: 'extraction',
      importance: 0.7,
      pinned: false,
      required: false,
      overrides: false,
      observedAt: 1,
      createdAt: 1,
      revision: 1,
      source: {
        kind: 'agent',
        id: researchId,
        entries: { from: 3, to: 3 },
        actorKind: 'operator',
        mentions: [researchId],
        everyone: false,
        replyToMessageId: null,
        available: true,
      },
    },
  ],
}
export const workspaceMemories = fn(() => ({
  current: memoryPage,
  refresh: fn(async () => undefined),
}))
export const mutateWorkspaceMemory = fn(async () => ({ status: 'applied' as const }))

export const openWorkspaceMemorySource = fn(async ({ memoryId }: { memoryId: string }) => {
  if (memoryId === 'mem-agent-1') {
    return {
      available: true,
      quote: '企業向け専用製品は対象外です。',
      conversationName: 'research とのDM',
      seq: 3,
      messageId: 'mem-agent-source',
    }
  }
  if (memoryId === 'mem-shared-1') {
    return {
      available: true,
      quote: '全員が日本語で報告する。',
      conversationName: '研究ルーム',
      seq: 1,
      messageId: 'mem-shared-source',
    }
  }
  return {
    available: true,
    quote: 'この比較では企業向け専用製品を除外する。',
    conversationName: '研究ルーム',
    seq: 1,
    messageId: 'mem-workspace-source',
  }
})

export const loadWorkspaceMemories = fn(async () => ({ memories: [] }))
