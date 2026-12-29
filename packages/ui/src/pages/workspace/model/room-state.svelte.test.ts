import { describe, expect, test, vi } from 'vite-plus/test'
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

const markWorkspaceRead = vi.fn()
const workspaceHistory = vi.fn()

function loadedRoom() {
  const room = createWorkspaceRoomState(async () => ({
    markWorkspaceRead,
    workspaceHistory,
  }))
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
      readPosition: 0,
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
    room.applyEvent({ type: 'turn_reset', workspaceId, turnId: 't1', tool: 'web_search' })
    expect(room.turns[0]?.partialText).toBeUndefined()
    expect(room.toolInUse('t1')).toBe('web_search')
    room.applyEvent({ type: 'turn_delta', workspaceId, turnId: 't1', delta: 'Hel' })
    expect(room.toolInUse('t1')).toBeUndefined()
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

  test('merges contiguous snapshots with loaded older pages without duplicates', () => {
    const room = createWorkspaceRoomState()
    room.select(workspaceId)
    const message = (seq: number) => ({
      seq,
      messageId: `m${seq}`,
      requestId: `r${seq}`,
      actor: { kind: 'operator' as const },
      content: `Message ${seq}`,
      mentions: [],
      createdAt: seq,
    })
    room.applyEvent({
      type: 'snapshot',
      workspaceId,
      workspace: { ...workspace, lastMessageSeq: 2 },
      messages: [message(1), message(2)],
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
      readPosition: 2,
    })
    room.applyEvent({
      type: 'snapshot',
      workspaceId,
      workspace: { ...workspace, lastMessageSeq: 4, revision: 2 },
      messages: [message(2), message(3), message(4)],
      turns: [
        {
          turnId: 't1',
          messageId: 'm1',
          agentId,
          state: 'completed',
          attempt: 1,
          createdAt: 1,
          resultMessageId: 'm2',
        },
        {
          turnId: 't2',
          messageId: 'm3',
          agentId,
          state: 'running',
          attempt: 1,
          createdAt: 3,
        },
      ],
      readPosition: 2,
    })
    expect(room.messages.map((item) => item.messageId)).toEqual(['m1', 'm2', 'm3', 'm4'])
    expect(room.turns).toMatchObject([
      { turnId: 't1', state: 'completed' },
      { turnId: 't2', state: 'running' },
    ])
  })

  test('drops older pages when a reconnect snapshot leaves a sequence gap', () => {
    const room = createWorkspaceRoomState()
    room.select(workspaceId)
    const message = (seq: number) => ({
      seq,
      messageId: `m${seq}`,
      requestId: `r${seq}`,
      actor: { kind: 'operator' as const },
      content: `Message ${seq}`,
      mentions: [],
      createdAt: seq,
    })
    room.applyEvent({
      type: 'snapshot',
      workspaceId,
      workspace,
      messages: [message(1), message(2)],
      turns: [
        {
          turnId: 't1',
          messageId: 'm1',
          agentId,
          state: 'completed',
          attempt: 1,
          createdAt: 1,
        },
      ],
      readPosition: 2,
    })
    room.applyEvent({
      type: 'snapshot',
      workspaceId,
      workspace: { ...workspace, lastMessageSeq: 5, revision: 3 },
      messages: [message(5)],
      turns: [
        {
          turnId: 't5',
          messageId: 'm5',
          agentId,
          state: 'running',
          attempt: 1,
          createdAt: 5,
        },
      ],
      readPosition: 2,
    })
    expect(room.messages.map((item) => item.messageId)).toEqual(['m5'])
    expect(room.turns.map((item) => item.turnId)).toEqual(['t5'])
    expect(room.hasOlder).toBe(true)
  })

  test('keeps a terminal turn state when another terminal state arrives', () => {
    const room = loadedRoom()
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
      },
    })
    room.applyEvent({
      type: 'turn',
      workspaceId,
      turn: {
        turnId: 't1',
        messageId: 'm1',
        agentId,
        state: 'failed',
        attempt: 1,
        createdAt: 1,
        error: 'late',
      },
    })
    expect(room.turns[0]).toMatchObject({ state: 'completed' })
  })

  test('restores the read position when marking read fails', async () => {
    const room = loadedRoom()
    markWorkspaceRead.mockRejectedValueOnce(new Error('offline'))
    await room.markRead(1)
    expect(room.readPosition).toBe(0)
    expect(room.workspace?.unreadCount).toBe(1)
  })

  test('does not restore a read failure into another selected room', async () => {
    const room = loadedRoom()
    const failed = Promise.withResolvers<void>()
    markWorkspaceRead.mockReturnValueOnce(failed.promise)
    const pending = room.markRead(1)
    room.select('019abf00-0000-7000-8000-000000000020')
    failed.reject(new Error('offline'))
    await pending
    expect(room.workspaceId).toBe('019abf00-0000-7000-8000-000000000020')
    expect(room.readPosition).toBe(0)
  })

  test('loads older history from the contiguous page boundary below an isolated active trigger', async () => {
    const room = createWorkspaceRoomState(async () => ({
      markWorkspaceRead,
      workspaceHistory,
    }))
    room.select(workspaceId)
    const message = (seq: number) => ({
      seq,
      messageId: `m${seq}`,
      requestId: `r${seq}`,
      actor: { kind: 'operator' as const },
      content: `Message ${seq}`,
      mentions: [],
      createdAt: seq,
    })
    room.applyEvent({
      type: 'snapshot',
      workspaceId,
      workspace: { ...workspace, lastMessageSeq: 101, revision: 2 },
      messages: [message(1), message(100), message(101)],
      turns: [
        {
          turnId: 't1',
          messageId: 'm1',
          agentId,
          state: 'running',
          attempt: 1,
          createdAt: 1,
        },
      ],
      readPosition: 101,
    })
    const page = {
      messages: [message(50), message(51)],
      turns: [],
      readPosition: 101,
    }
    const refresh = vi.fn(async () => {})
    workspaceHistory.mockReturnValueOnce({ refresh, current: page })
    expect(room.hasOlder).toBe(true)
    await room.loadOlder()
    expect(workspaceHistory).toHaveBeenLastCalledWith({
      workspaceId,
      before: 100,
      limit: 50,
    })
    expect(room.messages.map((item) => item.seq)).toEqual([1, 50, 51, 100, 101])
    expect(room.hasOlder).toBe(true)
  })

  test('drops stale pending and running turns absent from a reconnect snapshot', () => {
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
      type: 'snapshot',
      workspaceId,
      workspace: { ...workspace, revision: 2 },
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
      turns: [],
      readPosition: 0,
    })
    expect(room.turns).toEqual([])
  })

  test('preserves terminal turns for cached messages outside a reconnect snapshot', () => {
    const room = loadedRoom()
    room.applyEvent({
      type: 'message',
      workspaceId,
      message: {
        seq: 2,
        messageId: 'm2',
        requestId: 'r2',
        actor: { kind: 'operator' },
        content: 'Older',
        mentions: [agentId],
        createdAt: 2,
      },
    })
    room.applyEvent({
      type: 'turn',
      workspaceId,
      turn: {
        turnId: 't-failed',
        messageId: 'm2',
        agentId,
        state: 'failed',
        attempt: 1,
        createdAt: 2,
        error: 'failed',
      },
    })
    room.applyEvent({
      type: 'turn',
      workspaceId,
      turn: {
        turnId: 't-old-pending',
        messageId: 'm2',
        agentId,
        state: 'pending',
        attempt: 2,
        createdAt: 2,
      },
    })
    room.applyEvent({
      type: 'snapshot',
      workspaceId,
      workspace: { ...workspace, revision: 3, lastMessageSeq: 3 },
      messages: [
        {
          seq: 3,
          messageId: 'm3',
          requestId: 'r3',
          actor: { kind: 'operator' },
          content: 'New',
          mentions: [agentId],
          createdAt: 3,
        },
      ],
      turns: [],
      readPosition: 0,
    })
    expect(room.turns.map((turn) => turn.turnId)).toEqual(['t-failed'])
  })

  test('advances membership epoch when members change externally', () => {
    const room = loadedRoom()
    const baseMember = workspace.members[0]
    if (baseMember === undefined) throw new Error('Missing member')
    const before = room.membershipEpoch
    room.applyEvent({
      type: 'summary',
      workspaceId,
      workspace: {
        ...workspace,
        revision: 2,
        members: [
          { ...baseMember, displayName: 'Research', status: 'active' },
          {
            ...baseMember,
            agentId: '019abf00-0000-7000-8000-000000000012',
            displayName: 'Reviewer',
            status: 'active',
          },
        ],
      },
    })
    expect(room.membershipEpoch).toBe(before + 1)
    room.applyEvent({
      type: 'summary',
      workspaceId,
      workspace: {
        ...workspace,
        revision: 3,
        lastMessageSeq: 2,
        members: [
          { ...baseMember, displayName: 'Research', status: 'active' },
          {
            ...baseMember,
            agentId: '019abf00-0000-7000-8000-000000000012',
            displayName: 'Reviewer',
            status: 'active',
          },
        ],
      },
    })
    expect(room.membershipEpoch).toBe(before + 1)
  })

  test('drops a stale failed turn when a later reply from the same author succeeded', () => {
    const room = loadedRoom()
    room.applyEvent({
      type: 'turn',
      workspaceId,
      turn: {
        turnId: 't1',
        messageId: 'm1',
        agentId,
        state: 'failed',
        attempt: 1,
        createdAt: 1,
        error: 'failed',
      },
    })
    room.applyEvent({
      type: 'snapshot',
      workspaceId,
      workspace: { ...workspace, revision: 2 },
      messages: [
        {
          seq: 2,
          messageId: 'm2',
          requestId: 'r2',
          actor: { kind: 'agent', agentId, displayName: 'Research' },
          content: 'Retried answer',
          mentions: [],
          replyToMessageId: 'm1',
          createdAt: 2,
        },
      ],
      turns: [],
      readPosition: 0,
    })
    expect(room.turns).toEqual([])
  })

  test('does not let an older room history load block a newly selected room', async () => {
    const first = Promise.withResolvers<void>()
    const second = vi.fn(async () => {})
    workspaceHistory.mockReturnValueOnce({ refresh: () => first.promise, current: undefined })
    workspaceHistory.mockReturnValueOnce({
      refresh: second,
      current: { messages: [], turns: [], readPosition: 0 },
    })
    const room = createWorkspaceRoomState(async () => ({ markWorkspaceRead, workspaceHistory }))
    room.select(workspaceId)
    room.applyEvent(
      snapshot({
        type: 'snapshot',
        workspaceId,
        workspace: { ...workspace, lastMessageSeq: 3 },
        messages: [
          {
            seq: 2,
            messageId: 'm2',
            requestId: 'r2',
            actor: { kind: 'operator' },
            content: 'Two',
            mentions: [],
            createdAt: 2,
          },
        ],
        turns: [],
        readPosition: 0,
      }),
    )
    const pending = room.loadOlder()
    const otherId = '019abf00-0000-7000-8000-000000000020'
    room.select(otherId)
    room.applyEvent(
      snapshot({
        type: 'snapshot',
        workspaceId: otherId,
        workspace: { ...workspace, workspaceId: otherId, lastMessageSeq: 3 },
        messages: [
          {
            seq: 2,
            messageId: 'other-2',
            requestId: 'other-r2',
            actor: { kind: 'operator' },
            content: 'Other',
            mentions: [],
            createdAt: 2,
          },
        ],
        turns: [],
        readPosition: 0,
      }),
    )
    await room.loadOlder()
    expect(second).toHaveBeenCalledTimes(1)
    first.resolve()
    await pending
  })

  test('keeps newer workspace metadata when an older snapshot arrives', () => {
    const room = loadedRoom()
    room.applyEvent({
      type: 'summary',
      workspaceId,
      workspace: { ...workspace, name: 'Newer', revision: 3, lastMessageSeq: 1, unreadCount: 0 },
    })
    room.applyEvent(
      snapshot({
        type: 'snapshot',
        workspaceId,
        workspace: { ...workspace, name: 'Older', revision: 2 },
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
        turns: [],
        readPosition: 0,
      }),
    )
    expect(room.workspace?.name).toBe('Newer')
    expect(room.workspace?.revision).toBe(3)
  })

  test('keeps live partial text when an older history page loads the same running turn', async () => {
    const room = createWorkspaceRoomState(async () => ({ markWorkspaceRead, workspaceHistory }))
    room.select(workspaceId)
    room.applyEvent(
      snapshot({
        type: 'snapshot',
        workspaceId,
        workspace: { ...workspace, lastMessageSeq: 100 },
        messages: [
          {
            seq: 90,
            messageId: 'm90',
            requestId: 'r90',
            actor: { kind: 'operator' },
            content: 'Trigger',
            mentions: [agentId],
            createdAt: 90,
          },
          {
            seq: 100,
            messageId: 'm100',
            requestId: 'r100',
            actor: { kind: 'operator' },
            content: 'Latest',
            mentions: [agentId],
            createdAt: 100,
          },
        ],
        turns: [
          {
            turnId: 't1',
            messageId: 'm90',
            agentId,
            state: 'running',
            attempt: 1,
            createdAt: 90,
          },
        ],
        readPosition: 100,
      }),
    )
    room.applyEvent({ type: 'turn_delta', workspaceId, turnId: 't1', delta: 'Hello' })
    const refresh = vi.fn(async () => {})
    workspaceHistory.mockReturnValueOnce({
      refresh,
      current: {
        messages: [
          {
            seq: 90,
            messageId: 'm90',
            requestId: 'r90',
            actor: { kind: 'operator' },
            content: 'Trigger',
            mentions: [agentId],
            createdAt: 90,
          },
        ],
        turns: [
          {
            turnId: 't1',
            messageId: 'm90',
            agentId,
            state: 'running',
            attempt: 1,
            createdAt: 90,
            partialText: 'Hel',
          },
        ],
        readPosition: 100,
      },
    })
    await room.loadOlder()
    expect(refresh).toHaveBeenCalledTimes(1)
    expect(room.messages.map((message) => message.seq)).toEqual([90, 100])
    expect(room.turns[0]?.partialText).toBe('Hello')
  })

  test('keeps a valid mention through a delayed paused summary while the agent registry is active', () => {
    const room = loadedRoom()
    room.setAgentRegistry([agentId])
    room.toggleMention(workspaceId, agentId)
    expect(room.mentions(workspaceId)).toEqual([agentId])
    room.applyEvent({
      type: 'summary',
      workspaceId,
      workspace: {
        ...workspace,
        revision: 2,
        members: [{ agentId, displayName: 'Research', status: 'paused', participation: 'normal' }],
      },
    })
    expect(room.mentions(workspaceId)).toEqual([agentId])
    room.setAgentRegistry([])
    expect(room.mentions(workspaceId)).toEqual([])
  })

  test('takes instructions from a detail summary and keeps them otherwise', () => {
    const room = loadedRoom()
    room.applyEvent({
      type: 'summary',
      workspaceId,
      workspace: { ...workspace, revision: 2, instructions: 'Edited elsewhere' },
    })
    expect(room.workspace?.instructions).toBe('Edited elsewhere')
    const { instructions: _instructions, ...summary } = workspace
    room.applyEvent({ type: 'summary', workspaceId, workspace: { ...summary, revision: 3 } })
    expect(room.workspace?.instructions).toBe('Edited elsewhere')
  })

  test('reports a lost recipient until the operator chooses again or drops the draft', () => {
    const room = loadedRoom()
    const loseRecipient = () => {
      room.setAgentRegistry([agentId])
      room.setMentions(workspaceId, [agentId])
      expect(room.lostRecipients(workspaceId)).toEqual([])
      room.setAgentRegistry([])
      expect(room.mentions(workspaceId)).toEqual([])
      expect(room.lostRecipients(workspaceId)).toEqual([agentId])
    }
    room.setDraft(workspaceId, 'For research only')
    loseRecipient()
    room.toggleMention(workspaceId, agentId)
    expect(room.lostRecipients(workspaceId)).toEqual([])
    loseRecipient()
    room.setDraft(workspaceId, '')
    expect(room.lostRecipients(workspaceId)).toEqual([])
  })

  test('remembers the chosen recipients while unavailable ones are pruned', () => {
    const room = loadedRoom()
    const secondId = '019abf00-0000-7000-8000-000000000022'
    const [first] = workspace.members
    if (first === undefined) throw new Error('Missing member')
    room.applyEvent({
      type: 'summary',
      workspaceId,
      workspace: {
        ...workspace,
        revision: 2,
        members: [first, { ...first, agentId: secondId, displayName: 'Review' }],
      },
    })
    room.setMentions(workspaceId, [agentId, secondId])
    room.setAgentRegistry([secondId])
    expect(room.mentions(workspaceId)).toEqual([secondId])
    expect(room.chosenRecipients(workspaceId)).toEqual([agentId, secondId])
    expect(room.lostRecipients(workspaceId)).toEqual([])
    room.setAgentRegistry([])
    expect(room.lostRecipients(workspaceId)).toEqual([agentId, secondId])
    room.setAgentRegistry([agentId, secondId])
    room.toggleMention(workspaceId, secondId)
    expect(room.chosenRecipients(workspaceId)).toEqual([secondId])
  })

  test('prunes only invalid selected mentions when workspace members change', () => {
    const room = createWorkspaceRoomState(async () => ({ markWorkspaceRead, workspaceHistory }))
    room.select(workspaceId)
    const secondId = '019abf00-0000-7000-8000-000000000022'
    const firstMember = {
      agentId,
      displayName: 'Research',
      status: 'active' as const,
      participation: 'normal' as const,
    }
    const secondMember = {
      agentId: secondId,
      displayName: 'Reviewer',
      status: 'active' as const,
      participation: 'normal' as const,
    }
    const twoMembers = [firstMember, secondMember]
    room.applyEvent(
      snapshot({
        type: 'snapshot',
        workspaceId,
        workspace: { ...workspace, members: twoMembers, lastMessageSeq: 1 },
        messages: [],
        turns: [],
        readPosition: 0,
      }),
    )
    room.toggleMention(workspaceId, agentId)
    room.toggleMention(workspaceId, secondId)
    expect(room.mentions(workspaceId)).toEqual([agentId, secondId])
    room.applyEvent({
      type: 'summary',
      workspaceId,
      workspace: { ...workspace, revision: 2, members: [firstMember] },
    })
    expect(room.mentions(workspaceId)).toEqual([agentId])
    room.toggleMention(workspaceId, secondId)
    room.setWorkspace({ ...workspace, revision: 3, members: [firstMember] })
    expect(room.mentions(workspaceId)).toEqual([agentId])
    room.toggleMention(workspaceId, secondId)
    room.applyEvent(
      snapshot({
        type: 'snapshot',
        workspaceId,
        workspace: { ...workspace, revision: 4, members: [firstMember] },
        messages: [],
        turns: [],
        readPosition: 0,
      }),
    )
    expect(room.mentions(workspaceId)).toEqual([agentId])
  })

  test('does not let a completed markRead from another room change the confirmed position', async () => {
    const first = Promise.withResolvers<void>()
    markWorkspaceRead.mockReturnValueOnce(first.promise)
    const room = loadedRoom()
    const otherId = '019abf00-0000-7000-8000-000000000021'
    const pending = room.markRead(100)
    room.select(otherId)
    room.applyEvent(
      snapshot({
        type: 'snapshot',
        workspaceId: otherId,
        workspace: { ...workspace, workspaceId: otherId, lastMessageSeq: 10, unreadCount: 0 },
        messages: [],
        turns: [],
        readPosition: 0,
      }),
    )
    first.resolve()
    await pending
    markWorkspaceRead.mockRejectedValueOnce(new Error('offline'))
    await room.markRead(1)
    expect(room.readPosition).toBe(0)
    expect(room.workspace?.unreadCount).toBe(10)
  })

  test('restores the confirmed read position when concurrent markRead calls all fail', async () => {
    markWorkspaceRead.mockRejectedValue(new Error('offline'))
    const room = loadedRoom()
    room.applyEvent({
      type: 'message',
      workspaceId,
      message: {
        seq: 2,
        messageId: 'm2',
        requestId: 'r2',
        actor: { kind: 'operator' },
        content: 'Two',
        mentions: [],
        createdAt: 2,
      },
    })
    const first = room.markRead(1)
    const second = room.markRead(2)
    await Promise.all([first, second])
    expect(room.readPosition).toBe(0)
    expect(room.workspace?.unreadCount).toBe(2)
  })

  test('does not retry a failed read receipt for the same sequence', async () => {
    markWorkspaceRead.mockReset()
    markWorkspaceRead.mockRejectedValueOnce(new Error('offline'))
    markWorkspaceRead.mockResolvedValueOnce(undefined)
    const room = loadedRoom()
    room.applyEvent({
      type: 'message',
      workspaceId,
      message: {
        seq: 2,
        messageId: 'm2',
        requestId: 'r2',
        actor: { kind: 'operator' },
        content: 'Two',
        mentions: [],
        createdAt: 2,
      },
    })
    await room.markRead(2)
    expect(room.readPosition).toBe(0)
    await room.markRead(2)
    expect(markWorkspaceRead).toHaveBeenCalledTimes(1)
    room.applyEvent({
      type: 'message',
      workspaceId,
      message: {
        seq: 3,
        messageId: 'm3',
        requestId: 'r3',
        actor: { kind: 'operator' },
        content: 'Three',
        mentions: [],
        createdAt: 3,
      },
    })
    await room.markRead(3)
    expect(markWorkspaceRead).toHaveBeenCalledTimes(2)
    expect(room.readPosition).toBe(3)
  })

  test('keeps markRead rollback working when loadOlder advances its own generation', async () => {
    const receipt = Promise.withResolvers<number>()
    markWorkspaceRead.mockReturnValueOnce(receipt.promise)
    const refresh = vi.fn(async () => {})
    workspaceHistory.mockReturnValueOnce({
      refresh,
      current: { messages: [], turns: [], readPosition: 50 },
    })
    const room = createWorkspaceRoomState(async () => ({ markWorkspaceRead, workspaceHistory }))
    room.select(workspaceId)
    room.applyEvent(
      snapshot({
        type: 'snapshot',
        workspaceId,
        workspace: { ...workspace, lastMessageSeq: 51, unreadCount: 1 },
        messages: [
          {
            seq: 51,
            messageId: 'm51',
            requestId: 'r51',
            actor: { kind: 'operator' },
            content: 'Latest',
            mentions: [],
            createdAt: 51,
          },
        ],
        turns: [],
        readPosition: 50,
      }),
    )
    const pendingRead = room.markRead(51)
    await room.loadOlder()
    expect(refresh).toHaveBeenCalledTimes(1)
    expect(room.readPosition).toBe(51)
    receipt.reject(new Error('offline'))
    await pendingRead
    expect(room.readPosition).toBe(50)
  })

  test('ignores a completed history load after switching rooms and back', async () => {
    const pending = Promise.withResolvers<void>()
    const oldPage = {
      messages: [
        {
          seq: 1,
          messageId: 'old-a',
          requestId: 'old-a-r',
          actor: { kind: 'operator' as const },
          content: 'Old A',
          mentions: [],
          createdAt: 1,
        },
      ],
      turns: [],
      readPosition: 0,
    }
    workspaceHistory.mockReturnValueOnce({ refresh: () => pending.promise, current: oldPage })
    const room = createWorkspaceRoomState(async () => ({ markWorkspaceRead, workspaceHistory }))
    const otherId = '019abf00-0000-7000-8000-000000000031'
    room.select(workspaceId)
    room.applyEvent(
      snapshot({
        type: 'snapshot',
        workspaceId,
        workspace: { ...workspace, lastMessageSeq: 51, unreadCount: 1 },
        messages: [
          {
            seq: 51,
            messageId: 'm51',
            requestId: 'r51',
            actor: { kind: 'operator' },
            content: 'Latest',
            mentions: [],
            createdAt: 51,
          },
        ],
        turns: [],
        readPosition: 50,
      }),
    )
    const loading = room.loadOlder()
    room.select(otherId)
    room.applyEvent(
      snapshot({
        type: 'snapshot',
        workspaceId: otherId,
        workspace: { ...workspace, workspaceId: otherId, lastMessageSeq: 1 },
        messages: [
          {
            seq: 1,
            messageId: 'other-1',
            requestId: 'other-r1',
            actor: { kind: 'operator' },
            content: 'Other',
            mentions: [],
            createdAt: 1,
          },
        ],
        turns: [],
        readPosition: 1,
      }),
    )
    room.select(workspaceId)
    room.applyEvent(
      snapshot({
        type: 'snapshot',
        workspaceId,
        workspace: { ...workspace, revision: 5, lastMessageSeq: 51, unreadCount: 1 },
        messages: [
          {
            seq: 51,
            messageId: 'm51',
            requestId: 'r51',
            actor: { kind: 'operator' },
            content: 'Fresh A',
            mentions: [],
            createdAt: 51,
          },
        ],
        turns: [],
        readPosition: 50,
      }),
    )
    pending.resolve()
    await loading
    expect(room.messages.map((message) => message.content)).toEqual(['Fresh A'])
  })

  test('resets blocked read sequence after a reconnect snapshot', async () => {
    markWorkspaceRead.mockRejectedValueOnce(new Error('offline'))
    const room = loadedRoom()
    room.applyEvent({
      type: 'message',
      workspaceId,
      message: {
        seq: 2,
        messageId: 'm2',
        requestId: 'r2',
        actor: { kind: 'operator' },
        content: 'Two',
        mentions: [],
        createdAt: 2,
      },
    })
    await room.markRead(2)
    expect(room.readPosition).toBe(0)
    room.applyEvent(
      snapshot({
        type: 'snapshot',
        workspaceId,
        workspace: { ...workspace, lastMessageSeq: 2, unreadCount: 2 },
        messages: [],
        turns: [],
        readPosition: 0,
      }),
    )
    markWorkspaceRead.mockResolvedValueOnce(2)
    await room.markRead(2)
    expect(room.readPosition).toBe(2)
  })

  test('keeps pending send identity per workspace across selection changes', () => {
    const room = createWorkspaceRoomState(async () => ({
      markWorkspaceRead,
      workspaceHistory,
    }))
    room.select(workspaceId)
    room.setPendingSend(workspaceId, {
      requestId: 'request-1',
      content: 'Hello',
      mentions: [],
      everyone: false,
      selection: [],
      fileIds: [],
    })
    room.select('019abf00-0000-7000-8000-000000000099')
    room.select(workspaceId)
    expect(room.pendingSend(workspaceId)?.requestId).toBe('request-1')
    room.clearPendingSend(workspaceId, 'request-1')
    expect(room.pendingSend(workspaceId)).toBeUndefined()
  })

  test('does not reblock a read when a snapshot replaces state during its failed request', async () => {
    const pending = Promise.withResolvers<void>()
    markWorkspaceRead.mockReset()
    markWorkspaceRead.mockReturnValueOnce(pending.promise)
    const room = loadedRoom()
    const read = room.markRead(2)
    room.applyEvent(
      snapshot({
        type: 'snapshot',
        workspaceId,
        workspace: { ...workspace, lastMessageSeq: 2, unreadCount: 2 },
        messages: [],
        turns: [],
        readPosition: 0,
      }),
    )
    pending.reject(new Error('offline'))
    await read
    expect(room.readPosition).toBe(0)
    markWorkspaceRead.mockResolvedValueOnce(2)
    await room.markRead(2)
    expect(markWorkspaceRead).toHaveBeenCalledTimes(2)
    expect(room.readPosition).toBe(2)
  })

  test('recovers a failed read receipt when visibility returns', async () => {
    markWorkspaceRead.mockReset()
    markWorkspaceRead.mockRejectedValueOnce(new Error('offline'))
    markWorkspaceRead.mockResolvedValueOnce(undefined)
    const room = loadedRoom()
    await room.markRead(2)
    expect(room.readPosition).toBe(0)
    await room.markRead(2)
    expect(markWorkspaceRead).toHaveBeenCalledTimes(1)
    room.retryBlockedRead()
    await room.markRead(2)
    expect(markWorkspaceRead).toHaveBeenCalledTimes(2)
    expect(room.readPosition).toBe(2)
  })

  test('reports an older page that could not be loaded and allows another try', async () => {
    const room = createWorkspaceRoomState(async () => ({ markWorkspaceRead, workspaceHistory }))
    room.select(workspaceId)
    room.applyEvent(
      snapshot({
        type: 'snapshot',
        workspaceId,
        workspace: { ...workspace, lastMessageSeq: 9 },
        messages: [
          {
            seq: 9,
            messageId: 'm9',
            requestId: 'r9',
            actor: { kind: 'operator' },
            content: 'Latest',
            mentions: [],
            createdAt: 9,
          },
        ],
        turns: [],
        readPosition: 9,
      }),
    )
    workspaceHistory.mockReturnValueOnce({
      refresh: () => Promise.reject(new Error('offline')),
      current: undefined,
    })
    await expect(room.loadOlder()).rejects.toThrow('offline')
    expect(room.loadingOlder).toBe(false)
    expect(room.hasOlder).toBe(true)
  })

  test('keeps an unsent message across a reload', () => {
    const values = new Map<string, string>()
    vi.stubGlobal('sessionStorage', {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => void values.set(key, value),
      removeItem: (key: string) => void values.delete(key),
    })
    const before = createWorkspaceRoomState()
    before.loadDrafts()
    before.setDraft(workspaceId, '書きかけ')
    const after = createWorkspaceRoomState()
    after.loadDrafts()
    expect(after.draft(workspaceId)).toBe('書きかけ')
    after.setDraft(workspaceId, '')
    expect(values.size).toBe(0)
    vi.unstubAllGlobals()
  })

  test('does not revive routes or unsettled turns from history older than a snapshot', async () => {
    const pending = Promise.withResolvers<void>()
    workspaceHistory.mockReturnValueOnce({
      refresh: () => pending.promise,
      current: {
        messages: [
          {
            seq: 1,
            messageId: 'm1',
            requestId: 'r1',
            actor: { kind: 'operator' },
            content: 'Old',
            mentions: [],
            createdAt: 1,
          },
        ],
        turns: [
          {
            turnId: 'old-pending',
            messageId: 'm1',
            agentId,
            state: 'pending',
            attempt: 1,
            createdAt: 1,
          },
          {
            turnId: 'old-running',
            messageId: 'm1',
            agentId,
            state: 'running',
            attempt: 1,
            createdAt: 1,
          },
          {
            turnId: 'old-done',
            messageId: 'm1',
            agentId,
            state: 'completed',
            attempt: 1,
            createdAt: 1,
          },
        ],
        routingMessageIds: ['old-route'],
        readPosition: 0,
      },
    })
    const room = createWorkspaceRoomState(async () => ({ markWorkspaceRead, workspaceHistory }))
    room.select(workspaceId)
    room.applyEvent(
      snapshot({
        type: 'snapshot',
        workspaceId,
        workspace: { ...workspace, lastMessageSeq: 2 },
        messages: [
          {
            seq: 2,
            messageId: 'm2',
            requestId: 'r2',
            actor: { kind: 'operator' },
            content: 'New',
            mentions: [],
            createdAt: 2,
          },
        ],
        turns: [],
        routingMessageIds: [],
        readPosition: 2,
      }),
    )
    const loading = room.loadOlder()
    room.applyEvent(
      snapshot({
        type: 'snapshot',
        workspaceId,
        workspace: { ...workspace, lastMessageSeq: 2 },
        messages: [
          {
            seq: 2,
            messageId: 'm2',
            requestId: 'r2',
            actor: { kind: 'operator' },
            content: 'New',
            mentions: [],
            createdAt: 2,
          },
        ],
        turns: [],
        routingMessageIds: [],
        readPosition: 2,
      }),
    )
    pending.resolve()
    await loading
    expect(room.messages.map((message) => message.seq)).toEqual([1, 2])
    expect(room.routingMessageIds).toEqual([])
    expect(room.turns.map((turn) => turn.turnId)).toEqual(['old-done'])
  })

  test('updates work file links only for affected work ids', () => {
    const room = loadedRoom()
    const w1 = room.workFileEpoch('w1')
    const w2 = room.workFileEpoch('w2')
    const files = room.filesEpoch
    room.applyEvent({ type: 'files', workspaceId, revision: 1, sourceWorkIds: [] })
    expect(room.filesEpoch).toBe(files + 1)
    expect(room.workFileEpoch('w1')).toBe(w1)
    expect(room.workFileEpoch('w2')).toBe(w2)
    room.applyEvent({ type: 'files', workspaceId, revision: 2, sourceWorkIds: ['w2'] })
    expect(room.workFileEpoch('w1')).toBe(w1)
    const w2Next = room.workFileEpoch('w2')
    expect(w2Next).not.toBe(w2)
    room.applyEvent({ type: 'files', workspaceId, revision: 3, sourceWorkIds: ['w1'] })
    expect(room.workFileEpoch('w1')).not.toBe(w1)
    expect(room.workFileEpoch('w2')).toBe(w2Next)
    room.applyEvent({ type: 'files', workspaceId, revision: 4 })
    expect(room.workFileEpoch('w2')).not.toBe(w2Next)
  })

  test('keeps participation saves in order after another room was opened', async () => {
    const room = loadedRoom()
    const first = Promise.withResolvers<void>()
    const order: string[] = []
    const older = room.queueParticipationSave(workspaceId, agentId, async () => {
      await first.promise
      order.push('older')
      throw new Error('offline')
    })
    room.select('019abf00-0000-7000-8000-000000000099')
    room.select(workspaceId)
    const newer = room.queueParticipationSave(workspaceId, agentId, async () => {
      order.push('newer')
    })
    expect(room.participationSaves(workspaceId)).toHaveLength(1)
    expect(room.participationSaves('019abf00-0000-7000-8000-000000000099')).toEqual([])
    first.resolve()
    await expect(older).rejects.toThrow('offline')
    await newer
    expect(order).toEqual(['older', 'newer'])
    await vi.waitFor(() => expect(room.participationSaves(workspaceId)).toEqual([]))
  })
})
