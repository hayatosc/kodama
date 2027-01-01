import { runInDurableObject } from 'cloudflare:test'
import { env, exports } from 'cloudflare:workers'
import { beforeAll, describe, expect, it } from 'vite-plus/test'
import { uuidv7 } from '../../../shared/uuid.ts'
import { workspaceObjectName } from '../../../shared/workspace-object-name.ts'
import { newAgentId, seedOnce } from '../../../testing/management.ts'
import { workspaceExtractionJobs } from '../../memory/jobs.ts'
import { openLocalDb } from './db.ts'
import {
  activeWorkspaceTurns,
  cancelOrphanOptionalTurns,
  changeWorkspaceMembers,
  clearWorkspaceProjectionPending,
  completeWorkspaceTurn,
  markWorkspaceRead,
  planWorkspaceRoute,
  recoverRunningWorkspaceTurns,
  retryWorkspaceTurn,
  sendWorkspaceMessage,
  setWorkspaceMemberParticipation,
  startWorkspaceTurn,
  stopWorkspaceTurns,
  workspacePrimaryMessageId,
  workspaceProjectionPendingRevision,
  workspaceRoute,
  workspacePromptMessages,
  workspaceSnapshot,
  workspaceTurn,
  readWorkspaceExtractionEntries,
  markWorkspaceExtractionPending,
  setWorkspaceExtractionEnqueued,
  extendWorkspaceExtractionPending,
  workspaceExtractionState,
} from '../../workspaces/storage/workspace.ts'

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
        expect(
          workspacePromptMessages(local, second.message.seq, first.message.messageId, 2).map(
            (message) => message.content,
          ),
        ).toEqual(['First', 'First answer'])
      },
    )
  })

  it('cancels orphaned optional turns and rejects retrying superseded supplements', async () => {
    const first = await newAgentId()
    const second = await newAgentId()
    const workspace = await exports.default.createWorkspace({
      requestId: 'repo-optional-create',
      name: 'Optional Room',
      memberIds: [first, second],
    })
    await runInDurableObject(
      env.AGENTS.getByName(workspaceObjectName(workspace.workspaceId)),
      async (_, state) => {
        const local = await openLocalDb(state.storage)
        const createdAt = Date.now()
        const sent = sendWorkspaceMessage(local, {
          requestId: 'repo-optional-send',
          messageId: uuidv7(),
          payloadHash: 'optional',
          content: 'Route this',
          mentions: [],
          everyone: false,
          replyToMessageId: null,
          targetAgentIds: [],
          routingCandidates: [first, second],
          createdAt,
        })
        const planned = planWorkspaceRoute(local, {
          messageId: sent.message.messageId,
          primaryAgentId: first,
          optionalAgentId: second,
          createdAt,
        })
        const primary = planned.find((turn) => turn.slot === 0)
        const optional = planned.find((turn) => turn.slot === 1)
        if (primary === undefined || optional === undefined) throw new Error('Missing turns')
        expect(startWorkspaceTurn(local, primary.turnId, createdAt)).toBeDefined()
        expect(startWorkspaceTurn(local, optional.turnId, createdAt)).toBeUndefined()
        expect(recoverRunningWorkspaceTurns(local, createdAt + 1)).toEqual([
          { turnId: primary.turnId, agentId: first },
        ])
        expect(cancelOrphanOptionalTurns(local, createdAt + 2)).toEqual([
          expect.objectContaining({ turnId: optional.turnId, state: 'cancelled' }),
        ])

        const retrySent = sendWorkspaceMessage(local, {
          requestId: 'repo-optional-send-2',
          messageId: uuidv7(),
          payloadHash: 'optional-2',
          content: 'Route this again',
          mentions: [],
          everyone: false,
          replyToMessageId: null,
          targetAgentIds: [],
          routingCandidates: [first, second],
          createdAt: createdAt + 3,
        })
        const retryPlanned = planWorkspaceRoute(local, {
          messageId: retrySent.message.messageId,
          primaryAgentId: first,
          optionalAgentId: second,
          createdAt: createdAt + 4,
        })
        const retryPrimary = retryPlanned.find((turn) => turn.slot === 0)
        const retryOptional = retryPlanned.find((turn) => turn.slot === 1)
        if (retryPrimary === undefined || retryOptional === undefined)
          throw new Error('Missing turns')
        expect(startWorkspaceTurn(local, retryPrimary.turnId, createdAt + 5)).toBeDefined()
        const completed = completeWorkspaceTurn(local, {
          turnId: retryPrimary.turnId,
          messageId: uuidv7(),
          requestId: `turn:${retryPrimary.turnId}`,
          payloadHash: 'primary',
          actorAgentId: first,
          actorDisplayName: 'Primary',
          actorAvatarJson: null,
          content: 'Primary answer',
          replyToMessageId: retrySent.message.messageId,
          createdAt: createdAt + 6,
        })
        expect(completed).toBeDefined()
        stopWorkspaceTurns(local, { turnId: retryOptional.turnId }, createdAt + 7)
        sendWorkspaceMessage(local, {
          requestId: 'repo-optional-send-3',
          messageId: uuidv7(),
          payloadHash: 'optional-3',
          content: 'New question',
          mentions: [first],
          everyone: false,
          replyToMessageId: null,
          targetAgentIds: [first],
          createdAt: createdAt + 8,
        })
        expect(() =>
          retryWorkspaceTurn(
            local,
            { requestId: 'repo-optional-retry', turnId: retryOptional.turnId },
            createdAt + 9,
          ),
        ).toThrow('was superseded')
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
  it('preserves member preferences through legacy rollback edits and cleans stale backups on rejoin', async () => {
    const first = await newAgentId()
    const second = await newAgentId()
    const workspace = await exports.default.createWorkspace({
      requestId: 'repo-rollback-create',
      name: 'Rollback Room',
      memberIds: [first, second],
    })
    await runInDurableObject(
      env.AGENTS.getByName(workspaceObjectName(workspace.workspaceId)),
      async (_, state) => {
        const local = await openLocalDb(state.storage)
        const now = Date.now()
        setWorkspaceMemberParticipation(
          local,
          { requestId: 'repo-rollback-mention', agentId: first, participation: 'mentioned' },
          now,
        )
        local.sql.exec('DELETE FROM kodama_workspace_members')
        local.sql.exec(
          `INSERT INTO kodama_workspace_members (agent_id, position, added_at) VALUES ('${first}', 0, ${now}), ('${second}', 1, ${now})`,
        )
        const restored = workspaceSnapshot(local)
        expect(restored.participations[first]).toBe('mentioned')
        expect(restored.participations[second]).toBe('normal')
        expect(restored.memberGenerations[first]).toBe(1)
        const removed = changeWorkspaceMembers(
          local,
          { requestId: 'repo-rollback-remove', memberIds: [second] },
          now + 1,
        )
        expect(removed.memberGenerations[first]).toBeUndefined()
        const readded = changeWorkspaceMembers(
          local,
          { requestId: 'repo-rollback-readd', memberIds: [first, second] },
          now + 2,
        )
        expect(readded.memberGenerations[first]).toBe(3)
        expect(readded.participations[first]).toBe('normal')
      },
    )
  })
  it('clears legacy rollback backups at the end of member edits and invalidates stale route candidates', async () => {
    const first = await newAgentId()
    const second = await newAgentId()
    const workspace = await exports.default.createWorkspace({
      requestId: 'repo-legacy-route-create',
      name: 'Legacy Route Room',
      memberIds: [first, second],
    })
    await runInDurableObject(
      env.AGENTS.getByName(workspaceObjectName(workspace.workspaceId)),
      async (_, state) => {
        const local = await openLocalDb(state.storage)
        const now = Date.now()
        setWorkspaceMemberParticipation(
          local,
          { requestId: 'repo-legacy-route-mention', agentId: first, participation: 'mentioned' },
          now,
        )
        local.sql.exec('DELETE FROM kodama_workspace_members')
        local.sql.exec(
          `INSERT INTO kodama_workspace_members (agent_id, position, added_at) VALUES ('${second}', 0, ${now})`,
        )
        local.sql.exec(
          `INSERT INTO kodama_workspace_requests (request_id, kind, payload_hash, created_at) VALUES ('repo-legacy-remove', 'members', 'legacy', ${now + 1})`,
        )
        const [backup] = local.sql
          .exec('SELECT COUNT(*) AS count FROM kodama_workspace_member_rollback')
          .toArray()
        expect(backup?.count).toBe(0)
        local.sql.exec('DELETE FROM kodama_workspace_members')
        local.sql.exec(
          `INSERT INTO kodama_workspace_members (agent_id, position, added_at) VALUES ('${first}', 0, ${now + 2}), ('${second}', 1, ${now + 2})`,
        )
        local.sql.exec(
          `INSERT INTO kodama_workspace_requests (request_id, kind, payload_hash, created_at) VALUES ('repo-legacy-readd', 'members', 'legacy', ${now + 3})`,
        )
        const readded = workspaceSnapshot(local)
        expect(readded.participations[first]).toBe('normal')
        expect(readded.memberGenerations[first]).toBe(1)
        const kept = sendWorkspaceMessage(local, {
          requestId: 'repo-legacy-route-keep',
          messageId: uuidv7(),
          payloadHash: 'keep',
          content: 'Keep route',
          mentions: [],
          everyone: false,
          replyToMessageId: null,
          targetAgentIds: [],
          routingCandidates: [second],
          createdAt: now + 4,
        })
        const dropped = sendWorkspaceMessage(local, {
          requestId: 'repo-legacy-route-drop',
          messageId: uuidv7(),
          payloadHash: 'drop',
          content: 'Drop route',
          mentions: [],
          everyone: false,
          replyToMessageId: null,
          targetAgentIds: [],
          routingCandidates: [first],
          createdAt: now + 5,
        })
        local.sql.exec('DELETE FROM kodama_workspace_members')
        local.sql.exec(
          `INSERT INTO kodama_workspace_members (agent_id, position, added_at) VALUES ('${second}', 0, ${now + 2})`,
        )
        local.sql.exec(
          `INSERT INTO kodama_workspace_requests (request_id, kind, payload_hash, created_at) VALUES ('repo-legacy-route-edit', 'members', 'legacy', ${now + 6})`,
        )
        expect(workspaceRoute(local, kept.message.messageId)?.state).toBe('selecting')
        expect(workspaceRoute(local, dropped.message.messageId)?.state).toBe('cancelled')
      },
    )
  })
  it('prunes rollback backups for members removed by the current worker', async () => {
    const first = await newAgentId()
    const second = await newAgentId()
    const workspace = await exports.default.createWorkspace({
      requestId: 'repo-rollback-prune-create',
      name: 'Prune Room',
      memberIds: [first, second],
    })
    await runInDurableObject(
      env.AGENTS.getByName(workspaceObjectName(workspace.workspaceId)),
      async (_, state) => {
        const local = await openLocalDb(state.storage)
        const now = Date.now()
        setWorkspaceMemberParticipation(
          local,
          { requestId: 'repo-rollback-prune-mention', agentId: first, participation: 'mentioned' },
          now,
        )
        changeWorkspaceMembers(
          local,
          { requestId: 'repo-rollback-prune-remove', memberIds: [second] },
          now + 1,
        )
        const [backup] = local.sql
          .exec(
            `SELECT COUNT(*) AS count FROM kodama_workspace_member_rollback WHERE agent_id = '${first}'`,
          )
          .toArray()
        expect(backup?.count).toBe(0)
        local.sql.exec(
          `INSERT INTO kodama_workspace_members (agent_id, position, added_at) VALUES ('${first}', 1, ${now + 2})`,
        )
        const legacy = workspaceSnapshot(local)
        expect(legacy.participations[first]).toBe('normal')
        expect(legacy.memberGenerations[first]).toBe(1)
      },
    )
  })

  it('retries only eligible members and finds a primary answer from a later attempt', async () => {
    const agentId = await newAgentId()
    const workspace = await exports.default.createWorkspace({
      requestId: 'repo-retry-eligible-create',
      name: 'Retry Room',
      memberIds: [agentId],
    })
    await runInDurableObject(
      env.AGENTS.getByName(workspaceObjectName(workspace.workspaceId)),
      async (_, state) => {
        const local = await openLocalDb(state.storage)
        const now = Date.now()
        const send = (requestId: string, mentions: string[]) => {
          const sent = sendWorkspaceMessage(local, {
            requestId,
            messageId: uuidv7(),
            payloadHash: requestId,
            content: 'Please answer',
            mentions,
            everyone: false,
            replyToMessageId: null,
            targetAgentIds: [agentId],
            createdAt: now,
          })
          const turnId = sent.turns[0]?.turnId
          if (turnId === undefined) throw new Error('Missing turn')
          stopWorkspaceTurns(local, { turnId }, now)
          return { messageId: sent.message.messageId, turnId }
        }
        const ordinary = send('repo-retry-ordinary', [])
        const named = send('repo-retry-named', [agentId])
        const participate = (participation: 'mentioned' | 'normal') =>
          setWorkspaceMemberParticipation(
            local,
            { requestId: `repo-retry-${participation}`, agentId, participation },
            now,
          )
        participate('mentioned')
        expect(() =>
          retryWorkspaceTurn(local, { requestId: 'repo-retry-1', turnId: ordinary.turnId }, now),
        ).toThrow(/workspace_member_mentioned_only/)
        expect(
          retryWorkspaceTurn(local, { requestId: 'repo-retry-2', turnId: named.turnId }, now),
        ).toMatchObject({ state: 'pending', attempt: 2 })
        participate('normal')
        const retried = retryWorkspaceTurn(
          local,
          { requestId: 'repo-retry-3', turnId: ordinary.turnId },
          now,
        )
        startWorkspaceTurn(local, retried.turnId, now)
        const completed = completeWorkspaceTurn(local, {
          turnId: retried.turnId,
          messageId: 'repo-retry-answer',
          requestId: `turn:${retried.turnId}`,
          payloadHash: 'answer',
          actorAgentId: agentId,
          actorDisplayName: 'Primary',
          actorAvatarJson: null,
          content: 'Answer',
          replyToMessageId: ordinary.messageId,
          createdAt: now,
        })
        expect(completed).toBeDefined()
        expect(workspacePrimaryMessageId(local, ordinary.messageId)).toBe('repo-retry-answer')
      },
    )
  })
})

describe('workspace extraction entries', () => {
  it('exposes bounded entries with actor, mention and reply metadata', async () => {
    const agentId = await newAgentId()
    const workspace = await exports.default.createWorkspace({
      requestId: 'repo-extract-create',
      name: 'Extraction Room',
      memberIds: [agentId],
    })
    await runInDurableObject(
      env.AGENTS.getByName(workspaceObjectName(workspace.workspaceId)),
      async (_, state) => {
        const local = await openLocalDb(state.storage)
        sendWorkspaceMessage(local, {
          requestId: 'repo-extract-send',
          messageId: uuidv7(),
          payloadHash: 'extract',
          content: 'Write reports in Japanese from now on.',
          mentions: [agentId],
          everyone: false,
          replyToMessageId: null,
          targetAgentIds: [agentId],
          createdAt: Date.now(),
        })
        const page = readWorkspaceExtractionEntries(local, { after: 0, limit: 10 })
        expect(page.end).toBe(true)
        expect(page.through).toBe(1)
        expect(page.entries[0]).toMatchObject({
          id: 1,
          role: 'user',
          source: {
            actorKind: 'operator',
            mentions: [agentId],
            everyone: false,
            replyToMessageId: null,
          },
        })
        expect(page.entries[0]?.text).toContain(`[operator mentions=${agentId}]`)
        expect(page.entries[0]?.text).toContain('Write reports in Japanese from now on.')
        expect(readWorkspaceExtractionEntries(local, { after: 1, limit: 10 }).entries).toEqual([])
      },
    )
  })
})

describe('workspace extraction highwater', () => {
  it('tracks pending messages and enqueues disjoint post and reply ranges', async () => {
    const agentId = await newAgentId()
    const workspace = await exports.default.createWorkspace({
      requestId: 'repo-extract-highwater-create',
      name: 'Highwater Room',
      memberIds: [agentId],
    })
    await runInDurableObject(
      env.AGENTS.getByName(workspaceObjectName(workspace.workspaceId)),
      async (_, state) => {
        const local = await openLocalDb(state.storage)
        const sent = sendWorkspaceMessage(local, {
          requestId: 'repo-extract-highwater-send',
          messageId: uuidv7(),
          payloadHash: 'extract-highwater',
          content: 'First message',
          mentions: [agentId],
          everyone: false,
          replyToMessageId: null,
          targetAgentIds: [agentId],
          createdAt: Date.now(),
        })
        expect(workspaceExtractionState(local, workspace.workspaceId)).toMatchObject({
          pendingThrough: 1,
          enqueuedThrough: 0,
        })
        const turnId = sent.turns[0]?.turnId
        if (turnId === undefined) throw new Error('Missing turn')
        startWorkspaceTurn(local, turnId, Date.now())
        completeWorkspaceTurn(local, {
          turnId,
          messageId: uuidv7(),
          requestId: 'turn:highwater',
          payloadHash: 'turn:highwater',
          actorAgentId: agentId,
          actorDisplayName: 'Research',
          actorAvatarJson: null,
          content: 'Reply',
          replyToMessageId: sent.message.messageId,
          createdAt: Date.now(),
        })
        expect(workspaceExtractionState(local, workspace.workspaceId)).toMatchObject({
          pendingThrough: 2,
          enqueuedThrough: 0,
        })
        expect(workspaceExtractionJobs(workspace.workspaceId, 0, 2)).toMatchObject([
          { afterEntry: 0, throughEntry: 2 },
        ])
        setWorkspaceExtractionEnqueued(local, workspace.workspaceId, 2)
        extendWorkspaceExtractionPending(local, workspace.workspaceId, 3)
        expect(workspaceExtractionState(local, workspace.workspaceId)).toMatchObject({
          pendingThrough: 2,
          enqueuedThrough: 2,
        })
        markWorkspaceExtractionPending(local, workspace.workspaceId, 3, Date.now() + 5000)
        expect(workspaceExtractionState(local, workspace.workspaceId).pendingThrough).toBe(3)
      },
    )
  })
})
