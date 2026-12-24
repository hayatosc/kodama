import { describe, expect, test } from 'vite-plus/test'
import { createWorkspaceRoomState } from './room-state.svelte.js'
import type { WorkspaceStreamEvent } from '@kodama/agents/protocol'

const workspaceId = '019abf00-0000-7000-8000-000000000010'
const agentId = '019abf00-0000-7000-8000-000000000011'

const workspace = {
  workspaceId,
  name: 'Room',
  status: 'active' as const,
  members: [
    {
      agentId,
      displayName: 'Research',
      status: 'active' as const,
      participation: 'normal' as const,
    },
  ],
  revision: 1,
  lastMessageSeq: 1,
  unreadCount: 0,
  working: false,
  createdAt: 1,
  updatedAt: 2,
  instructions: '',
}

const snapshot = (event: WorkspaceStreamEvent) => event

function loadedRoom() {
  const room = createWorkspaceRoomState()
  room.select(workspaceId)
  room.applyEvent(
    snapshot({
      type: 'snapshot',
      workspaceId,
      workspace,
      messages: [
        {
          seq: 1,
          messageId: 'm1',
          requestId: 'r1',
          actor: { kind: 'operator' },
          content: 'Hello',
          mentions: [agentId],
          createdAt: 1,
        },
      ],
      turns: [
        {
          turnId: 't1',
          messageId: 'm1',
          agentId,
          state: 'pending',
          attempt: 1,
          createdAt: 1,
        },
      ],
      readPosition: 1,
    }),
  )
  return room
}

describe('workspace room state', () => {
  test('never regresses a turn to pending from a late POST response', () => {
    const room = loadedRoom()
    room.applyEvent({
      type: 'turn',
      workspaceId,
      turn: {
        turnId: 't1',
        messageId: 'm1',
        agentId,
        state: 'running',
        attempt: 1,
        createdAt: 1,
      },
    })
    room.applyEvent({
      type: 'turn_delta',
      workspaceId,
      turnId: 't1',
      delta: 'Hel',
    })
    room.applyEvent({
      type: 'turn',
      workspaceId,
      turn: {
        turnId: 't1',
        messageId: 'm1',
        agentId,
        state: 'pending',
        attempt: 1,
        createdAt: 1,
      },
    })
    expect(room.turns[0]).toMatchObject({ state: 'running', partialText: 'Hel' })
    room.applyEvent({
      type: 'turn',
      workspaceId,
      turn: {
        turnId: 't1',
        messageId: 'm1',
        agentId,
        state: 'completed',
        attempt: 1,
        createdAt: 1,
        resultMessageId: 'm2',
      },
    })
    room.applyEvent({
      type: 'turn',
      workspaceId,
      turn: {
        turnId: 't1',
        messageId: 'm1',
        agentId,
        state: 'pending',
        attempt: 1,
        createdAt: 1,
      },
    })
    expect(room.turns[0]).toMatchObject({ state: 'completed', resultMessageId: 'm2' })
    expect(room.turns[0]?.partialText).toBeUndefined()
  })

  test('keeps drafts per room and ignores events for another selected room', () => {
    const room = loadedRoom()
    room.setDraft(workspaceId, 'draft A')
    const otherId = '019abf00-0000-7000-8000-000000000020'
    room.select(otherId)
    room.applyEvent({
      type: 'message',
      workspaceId,
      message: {
        seq: 2,
        messageId: 'm2',
        requestId: 'r2',
        actor: { kind: 'operator' },
        content: 'late A',
        mentions: [],
        createdAt: 2,
      },
    })
    expect(room.messages).toEqual([])
    room.setDraft(otherId, 'draft B')
    expect(room.draft(workspaceId)).toBe('draft A')
    expect(room.draft(otherId)).toBe('draft B')
  })

  test('keeps terminal routes closed across delayed responses and snapshots', () => {
    const room = loadedRoom()
    room.applyEvent({ type: 'route', workspaceId, messageId: 'm1', active: true })
    expect(room.routingMessageIds).toEqual(['m1'])
    room.applyEvent({ type: 'route', workspaceId, messageId: 'm1', active: false })
    room.applyEvent({ type: 'route', workspaceId, messageId: 'm1', active: true })
    expect(room.routingMessageIds).toEqual([])
    const epoch = room.snapshotEpoch
    room.applyEvent({
      type: 'snapshot',
      workspaceId,
      workspace,
      messages: [],
      turns: [],
      routingMessageIds: [],
      readPosition: 1,
    })
    expect(room.snapshotEpoch).toBe(epoch + 1)
    room.applyEvent({ type: 'route', workspaceId, messageId: 'm1', active: true })
    expect(room.routingMessageIds).toEqual([])
    room.applyEvent({ type: 'route', workspaceId, messageId: 'm2', active: true })
    expect(room.routingMessageIds).toEqual(['m2'])
  })

  test('keeps the newer summary revision', () => {
    const room = loadedRoom()
    room.applyEvent({
      type: 'summary',
      workspaceId,
      workspace: { ...workspace, name: 'New', revision: 3, unreadCount: 2 },
    })
    room.applyEvent({
      type: 'summary',
      workspaceId,
      workspace: { ...workspace, name: 'Old', revision: 2, unreadCount: 1 },
    })
    expect(room.workspace).toMatchObject({ name: 'New', revision: 3, unreadCount: 2 })
  })
})
