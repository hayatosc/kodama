import { runInDurableObject } from 'cloudflare:test'
import { env, exports } from 'cloudflare:workers'
import { beforeAll, describe, expect, it } from 'vite-plus/test'
import { uuidv7 } from '../../lib/uuid.ts'
import { workspaceObjectName } from '../../lib/workspace-object-name.ts'
import { newAgentId, seedOnce } from '../../testing/management.ts'
import { openLocalDb } from './local.ts'
import {
  activeWorkspaceTurns,
  changeWorkspaceMembers,
  clearWorkspaceProjectionPending,
  completeWorkspaceTurn,
  markWorkspaceRead,
  recoverRunningWorkspaceTurns,
  sendWorkspaceMessage,
  startWorkspaceTurn,
  stopWorkspaceTurns,
  workspaceProjectionPendingRevision,
  workspacePromptMessages,
  workspaceSnapshot,
  workspaceTurn,
} from './workspace.repository.ts'

beforeAll(seedOnce)

describe('workspace projection recovery', () => {
  it('arms projection retry for every revision mutation and failed recovery', async () => {
    const agentId = await newAgentId()
    const workspace = await exports.default.createWorkspace({
      requestId: 'repo-pending-create',
      name: 'Pending Room',
      memberIds: [agentId],
    })
    await runInDurableObject(
      env.AGENTS.getByName(workspaceObjectName(workspace.workspaceId)),
      async (_, state) => {
        const local = await openLocalDb(state.storage)
        const clear = () =>
          clearWorkspaceProjectionPending(local, workspaceSnapshot(local).revision)
        clear()
        expect(workspaceProjectionPendingRevision(local)).toBe(0)

        const sent = sendWorkspaceMessage(local, {
          requestId: 'repo-pending-send',
          messageId: uuidv7(),
          payloadHash: 'send',
          content: 'Hello',
          mentions: [agentId],
          everyone: false,
          replyToMessageId: null,
          targetAgentIds: [agentId],
          createdAt: Date.now(),
        })
        expect(workspaceProjectionPendingRevision(local)).toBeGreaterThan(0)
        clear()

        const turnId = sent.turns[0]?.turnId
        if (turnId === undefined) throw new Error('Missing turn')
        stopWorkspaceTurns(local, { turnId }, Date.now())
        expect(workspaceProjectionPendingRevision(local)).toBeGreaterThan(0)
        clear()

        markWorkspaceRead(local, { lastReadSeq: 1 }, Date.now())
        expect(workspaceProjectionPendingRevision(local)).toBeGreaterThan(0)
        clear()

        const sent2 = sendWorkspaceMessage(local, {
          requestId: 'repo-pending-send-2',
          messageId: uuidv7(),
          payloadHash: 'send-2',
          content: 'Again',
          mentions: [agentId],
          everyone: false,
          replyToMessageId: null,
          targetAgentIds: [agentId],
          createdAt: Date.now(),
        })
        const turn2 = sent2.turns[0]?.turnId
        if (turn2 === undefined) throw new Error('Missing second turn')
        startWorkspaceTurn(local, turn2, Date.now())
        clear()

        expect(recoverRunningWorkspaceTurns(local, Date.now())).toEqual([
          { turnId: turn2, agentId },
        ])
        expect(workspaceProjectionPendingRevision(local)).toBeGreaterThan(0)
        expect(workspaceTurn(local, turn2)).toMatchObject({
          state: 'failed',
          error: 'workspace_turn_interrupted',
        })
      },
    )
  })

  it('orders active turns by trigger sequence and keeps earlier replies in prompts', async () => {
    const agentId = await newAgentId()
    const workspace = await exports.default.createWorkspace({
      requestId: 'repo-order-create',
      name: 'Order Room',
      memberIds: [agentId],
    })
    await runInDurableObject(
      env.AGENTS.getByName(workspaceObjectName(workspace.workspaceId)),
      async (_, state) => {
        const local = await openLocalDb(state.storage)
        const createdAt = Date.now()
        const first = sendWorkspaceMessage(local, {
          requestId: 'repo-order-send-1',
          messageId: uuidv7(),
          payloadHash: 'order-1',
          content: 'First',
          mentions: [agentId],
          everyone: false,
          replyToMessageId: null,
          targetAgentIds: [agentId],
          createdAt,
        })
        const second = sendWorkspaceMessage(local, {
          requestId: 'repo-order-send-2',
          messageId: uuidv7(),
          payloadHash: 'order-2',
          content: 'Second',
          mentions: [agentId],
          everyone: false,
          replyToMessageId: null,
          targetAgentIds: [agentId],
          createdAt,
        })
        expect(activeWorkspaceTurns(local).map((turn) => turn.messageId)).toEqual([
          first.message.messageId,
          second.message.messageId,
        ])
        const turn = first.turns[0]
        if (turn === undefined) throw new Error('Missing turn')
        startWorkspaceTurn(local, turn.turnId, createdAt)
        const completed = completeWorkspaceTurn(local, {
          turnId: turn.turnId,
          messageId: uuidv7(),
          requestId: `turn:${turn.turnId}`,
          payloadHash: 'reply',
          actorAgentId: agentId,
          actorDisplayName: 'Agent',
          actorAvatarJson: null,
          content: 'First answer',
          replyToMessageId: first.message.messageId,
          createdAt: createdAt + 1,
        })
        expect(completed).toBeDefined()
        expect(
          workspacePromptMessages(local, second.message.seq, second.message.messageId, 40).map(
            (message) => message.content,
          ),
        ).toEqual(['First', 'First answer', 'Second'])
      },
    )
  })

  it('orders a late reply by its target sequence even when the target is outside the window', async () => {
    const agentId = await newAgentId()
    const workspace = await exports.default.createWorkspace({
      requestId: 'repo-late-target-create',
      name: 'Late Target Room',
      memberIds: [agentId],
    })
    await runInDurableObject(
      env.AGENTS.getByName(workspaceObjectName(workspace.workspaceId)),
      async (_, state) => {
        const local = await openLocalDb(state.storage)
        const createdAt = Date.now()
        const first = sendWorkspaceMessage(local, {
          requestId: 'repo-late-target-send-1',
          messageId: uuidv7(),
          payloadHash: 'late-1',
          content: 'First',
          mentions: [agentId],
          everyone: false,
          replyToMessageId: null,
          targetAgentIds: [agentId],
          createdAt,
        })
        const second = sendWorkspaceMessage(local, {
          requestId: 'repo-late-target-send-2',
          messageId: uuidv7(),
          payloadHash: 'late-2',
          content: 'Second',
          mentions: [agentId],
          everyone: false,
          replyToMessageId: null,
          targetAgentIds: [agentId],
          createdAt: createdAt + 1,
        })
        const turn = first.turns[0]
        if (turn === undefined) throw new Error('Missing turn')
        startWorkspaceTurn(local, turn.turnId, createdAt)
        const completed = completeWorkspaceTurn(local, {
          turnId: turn.turnId,
          messageId: uuidv7(),
          requestId: `turn:${turn.turnId}`,
          payloadHash: 'reply',
          actorAgentId: agentId,
          actorDisplayName: 'Agent',
          actorAvatarJson: null,
          content: 'First answer',
          replyToMessageId: first.message.messageId,
          createdAt: createdAt + 2,
        })
        expect(completed).toBeDefined()
        expect(
          workspacePromptMessages(local, second.message.seq, second.message.messageId, 2).map(
            (message) => message.content,
          ),
        ).toEqual(['First answer', 'Second'])
      },
    )
  })
})

describe('workspace membership generations', () => {
  it('defaults participation and generations and keeps rejoined members distinct', async () => {
    const first = await newAgentId()
    const second = await newAgentId()
    const workspace = await exports.default.createWorkspace({
      requestId: 'repo-generation-create',
      name: 'Generation Room',
      memberIds: [first, second],
    })
    await runInDurableObject(
      env.AGENTS.getByName(workspaceObjectName(workspace.workspaceId)),
      async (_, state) => {
        const local = await openLocalDb(state.storage)
        const initial = workspaceSnapshot(local)
        expect(initial.membershipGeneration).toBe(1)
        expect(initial.participations).toEqual({ [first]: 'normal', [second]: 'normal' })
        expect(initial.memberGenerations).toEqual({ [first]: 1, [second]: 1 })
        const sent = sendWorkspaceMessage(local, {
          requestId: 'repo-generation-send',
          messageId: uuidv7(),
          payloadHash: 'generation',
          content: 'Work',
          mentions: [first],
          everyone: false,
          replyToMessageId: null,
          targetAgentIds: [first],
          createdAt: Date.now(),
        })
        const turn = sent.turns[0]
        if (turn === undefined) throw new Error('Missing turn')
        expect(turn.memberGeneration).toBe(1)
        expect(startWorkspaceTurn(local, turn.turnId, Date.now())).toBeDefined()
        const removed = changeWorkspaceMembers(
          local,
          { requestId: 'repo-generation-remove', memberIds: [second] },
          Date.now(),
        )
        expect(removed.membershipGeneration).toBe(2)
        expect(workspaceTurn(local, turn.turnId)?.state).toBe('cancelled')
        expect(startWorkspaceTurn(local, turn.turnId, Date.now())).toBeUndefined()
        const rejoined = changeWorkspaceMembers(
          local,
          { requestId: 'repo-generation-rejoin', memberIds: [first, second] },
          Date.now(),
        )
        expect(rejoined.membershipGeneration).toBe(3)
        expect(rejoined.memberGenerations[first]).toBe(3)
        expect(rejoined.participations[first]).toBe('normal')
        expect(workspaceTurn(local, turn.turnId)?.state).toBe('cancelled')
      },
    )
  })
})
