import { exports } from 'cloudflare:workers'
import { beforeAll, describe, expect, it, vi } from 'vite-plus/test'
import { uuidv7 } from '../../lib/uuid.ts'
import type { HandoffProposalInput } from '../../protocol.ts'
import { management, newAgentId } from '../../testing/management.ts'
import { credentialCall } from '../../testing/credentials.ts'
import { activeMainAgent } from '../main-agent.repository.ts'
import {
  confirmHandoff as confirmService,
  handoffReceiptsForRequests,
  proposeHandoff,
  resolveHandoffNames,
} from './handoff.service.ts'
import { mainAgentState, setMainAgent } from '../main-agent.repository.ts'
import * as consistency from '../consistency.repository.ts'
import * as handoffRepository from '../handoff.repository.ts'
import { getHandoff } from '../handoff.repository.ts'
import { findWorkspaceById } from '../workspace.repository.ts'
import { HandoffProposalInputSchema, parseInput } from '../../validation.ts'

describe('workspace handoff service', () => {
  let main: string
  let other: string
  let destinationId: string

  beforeAll(async () => {
    main = await newAgentId()
    other = await newAgentId()
    const state = await mainAgentState(management, Date.now())
    const assigned = await setMainAgent(
      management,
      {
        agentId: main,
        ...(state.agentId === undefined ? {} : { expectedAgentId: state.agentId }),
        expectedGeneration: state.generation,
      },
      Date.now(),
    )
    expect(assigned.status).toBe('applied')
    const destination = await exports.default.createWorkspace({
      requestId: uuidv7(),
      name: '移行先ルーム',
      instructions: '移行先の目標',
      memberIds: [other],
    })
    destinationId = destination.workspaceId
  })

  async function propose(
    requestId: string,
    input: Parameters<typeof proposeHandoff>[2],
    rewrite?: Parameters<typeof proposeHandoff>[1]['rewrite'],
  ) {
    const call = { ...credentialCall(), source: 'system' as const, now: Date.now() }
    const authority = await activeMainAgent(management, main, Date.now())
    if (authority === undefined) throw new Error('missing main authority')
    return proposeHandoff(
      call,
      {
        sourceAgentId: main,
        sourceRequestId: requestId,
        sourceSubmissionIds: [requestId],
        ...(rewrite && { rewrite }),
        mainAgentId: authority.agentId,
        mainGeneration: authority.generation,
      },
      input,
    )
  }

  it('reads the projected purpose and roster without opening the destination', async () => {
    expect(await exports.default.handoffDestination(destinationId)).toMatchObject({
      workspaceId: destinationId,
      name: '移行先ルーム',
      memberIds: [other],
      instructions: '移行先の目標',
    })
    expect(await exports.default.handoffDestination(uuidv7())).toBeNull()
  })

  it('rejects a send destination that requires mentions but allows open and reselection', async () => {
    const mentioned = await exports.default.createWorkspace({
      requestId: uuidv7(),
      name: '言及必須ルーム',
      instructions: 'メンション必須',
      memberIds: [other],
    })
    await exports.default.setWorkspaceMemberParticipation(mentioned.workspaceId, {
      requestId: uuidv7(),
      agentId: other,
      participation: 'mentioned',
    })
    const opened = await propose(uuidv7(), {
      action: 'open',
      requestText: 'ルームを開く',
      workspaceIds: [mentioned.workspaceId],
      selectedWorkspaceId: mentioned.workspaceId,
    })
    const openResult = await exports.default.confirmHandoff(opened.handoffKey, {
      expectedRevision: opened.revision,
    })
    expect(openResult.state).toBe('opened')
    const safeDestination = await exports.default.createWorkspace({
      requestId: uuidv7(),
      name: '再選択先ルーム',
      instructions: '再選択テスト専用',
      memberIds: [other],
    })
    const proposal = await propose(uuidv7(), {
      action: 'send',
      requestText: 'メンションなしで届くか',
      workspaceIds: [mentioned.workspaceId, safeDestination.workspaceId],
      selectedWorkspaceId: mentioned.workspaceId,
    })
    await expect(
      Promise.resolve(
        exports.default.confirmHandoff(proposal.handoffKey, {
          expectedRevision: proposal.revision,
        }),
      ),
    ).rejects.toThrow('handoff_destination_unavailable')
    const failed = await getHandoff(management, proposal.handoffKey)
    expect(failed?.state).toBe('proposed')
    const updated = await exports.default.updateHandoff(proposal.handoffKey, {
      expectedRevision: proposal.revision,
      selectedWorkspaceId: safeDestination.workspaceId,
    })
    const sent = await exports.default.confirmHandoff(proposal.handoffKey, {
      expectedRevision: updated.revision,
    })
    expect(sent.state).toBe('sent')
    expect(sent.resultWorkspaceId).toBe(safeDestination.workspaceId)
    const timeline = await exports.default.workspaceTimeline(mentioned.workspaceId, {})
    expect(timeline.messages).toHaveLength(0)
  })

  it('requires explicit directive for tool confirmation and sends only minimal request text', async () => {
    const requestId = uuidv7()
    const proposal = await propose(requestId, {
      action: 'send',
      requestText: '次の調査をお願いします',
      summary: '調査依頼',
      workspaceIds: [destinationId],
      selectedWorkspaceId: destinationId,
    })
    expect(proposal.state).toBe('proposed')
    await expect(
      Promise.resolve(
        exports.default.confirmHandoff(proposal.handoffKey, {
          expectedRevision: proposal.revision,
          explicitInput: true,
        }),
      ),
    ).rejects.toThrow()
    const before = await exports.default.workspaceTimeline(destinationId, {})
    expect(before.messages).toHaveLength(0)
    const sent = await exports.default.confirmHandoff(proposal.handoffKey, {
      expectedRevision: proposal.revision,
    })
    expect(sent.state).toBe('sent')
    expect(sent.resultWorkspaceId).toBe(destinationId)
    expect(sent.resultMessageId).toBeTypeOf('string')
    expect(sent.destinationLink).toBe(
      `/workspaces/${destinationId}?message=${sent.resultMessageId ?? ''}`,
    )
    const history = await exports.default.workspaceTimeline(destinationId, {})
    expect(history.messages.map((entry) => entry.content)).toContain('次の調査をお願いします')
    expect(history.messages.map((entry) => entry.content)).not.toContain('調査依頼')
    expect(history.messages[0]?.context).toBe('Summary: 調査依頼')
    expect(sent.sourceAgentId).toBe(main)
    expect(sent.sourceRequestId).toBe(requestId)
    const receipts = await exports.default.workspaceHandoffReceipts(main, requestId)
    expect(receipts.map((item) => item.handoffKey)).toContain(proposal.handoffKey)
  })

  it('sends only the body for an explicit destination directive and restores source DM context', async () => {
    const requestId = uuidv7()
    const proposal = await propose(requestId, {
      action: 'send',
      requestText: '本文だけを送る',
      summary: '要約は別context',
      workspaceIds: [destinationId],
      selectedWorkspaceId: destinationId,
    })
    const sent = await exports.default.confirmHandoff(proposal.handoffKey, {
      expectedRevision: proposal.revision,
    })
    expect(sent.state).toBe('sent')
    const timeline = await exports.default.workspaceTimeline(destinationId, {})
    const delivered = timeline.messages.find(
      (message) => message.messageId === sent.resultMessageId,
    )
    expect(delivered?.content).toBe('本文だけを送る')
    expect(delivered?.context).toBe('Summary: 要約は別context')
    expect(sent.sourceAgentId).toBe(main)
    expect(sent.sourceRequestId).toBe(requestId)
  })

  it.each([
    { summary: '  新しい前提  ', expected: '新しい前提' },
    { summary: '  ', expected: undefined },
  ])('applies the rewritten memo $summary to the saved proposal', async ({ summary, expected }) => {
    const original = await propose(uuidv7(), {
      action: 'send',
      requestText: '最初の依頼',
      workspaceIds: [destinationId],
      summary: '最初の前提',
    })
    const revised = await propose(
      uuidv7(),
      { action: 'send', requestText: '変更後の依頼', summary },
      {
        handoffKey: original.handoffKey,
        expectedRevision: original.revision,
        selectedWorkspaceId: destinationId,
      },
    )
    const saved = await getHandoff(management, revised.handoffKey)
    expect(saved?.state).toBe('proposed')
    expect(saved?.summary).toBe(expected)
  })

  it('inserts only one replacement when two rewrites race on the same revision', async () => {
    const original = await propose(uuidv7(), {
      action: 'send',
      requestText: '最初の依頼',
      workspaceIds: [destinationId],
    })
    const previous = await getHandoff(management, original.handoffKey)
    if (!previous) throw new Error('Missing original')
    const proposals = ['案A', '案B'].map((requestText) => ({
      ...previous,
      requestText,
      handoffKey: uuidv7(),
      sourceRequestId: uuidv7(),
    }))
    const accepted = await Promise.all(
      proposals.map((candidate) =>
        handoffRepository.insertHandoff(management, candidate, previous),
      ),
    )
    expect(accepted.filter(Boolean)).toHaveLength(1)
    for (const [index, candidate] of proposals.entries()) {
      const stored = await getHandoff(management, candidate.handoffKey)
      expect(stored?.requestText).toBe(accepted[index] ? candidate.requestText : undefined)
    }
    expect(await getHandoff(management, original.handoffKey)).toMatchObject({
      state: 'dismissed',
      revision: 2,
    })
  })

  it('does not overwrite an existing handoff key with a different proposal', async () => {
    const requestId = uuidv7()
    await propose(requestId, {
      action: 'open',
      requestText: '開いて',
      workspaceIds: [destinationId],
      selectedWorkspaceId: destinationId,
    })
    await expect(
      Promise.resolve(
        propose(requestId, {
          action: 'open',
          requestText: '別の本文',
          workspaceIds: [destinationId],
          selectedWorkspaceId: destinationId,
        }),
      ),
    ).rejects.toThrow('handoff_conflict')
  })

  it('corrects a new workspace once in the same request, unless the operator edited the card', async () => {
    const requestId = uuidv7()
    const input = (memberIds: string[], name = '旅行先の相談') => ({
      action: 'open' as const,
      requestText: '話し合う場を作って',
      newWorkspace: { name, memberIds },
    })
    const first = await propose(requestId, input([]))
    await expect(Promise.resolve(propose(requestId, input([other], '別の部屋')))).rejects.toThrow(
      'handoff_conflict',
    )
    const corrected = await propose(requestId, input([other]))
    expect(corrected).toMatchObject({ handoffKey: first.handoffKey, revision: 2 })
    expect(await getHandoff(management, first.handoffKey)).toMatchObject({
      state: 'proposed',
      newWorkspace: { memberIds: expect.arrayContaining([other]) },
    })
    await expect(
      Promise.resolve(
        exports.default.confirmHandoff(first.handoffKey, { expectedRevision: first.revision }),
      ),
    ).rejects.toThrow('handoff_conflict')
    await expect(Promise.resolve(propose(requestId, input([])))).rejects.toThrow('handoff_conflict')
  })

  it('creates a new workspace without joining the main agent and opens its link', async () => {
    const requestId = uuidv7()
    const proposal = await propose(requestId, {
      action: 'open',
      requestText: '新しい部屋を開いて',
      newWorkspace: { name: '新規ハンドオフ', instructions: '新しい目標', memberIds: [other] },
    })
    const opened = await exports.default.confirmHandoff(proposal.handoffKey, {
      expectedRevision: proposal.revision,
    })
    expect(opened.state).toBe('opened')
    expect(opened.resultWorkspaceId).toBeTypeOf('string')
    expect(opened.destinationLink).toBe(`/workspaces/${opened.resultWorkspaceId ?? ''}`)
    const created = await findWorkspaceById(management, opened.resultWorkspaceId ?? '')
    expect(created?.memberIds.toSorted()).toEqual([main, other].toSorted())
  })

  it('does not auto-retry a proposed handoff', async () => {
    const proposal = await propose(uuidv7(), {
      action: 'open',
      requestText: '開く',
      workspaceIds: [destinationId],
      selectedWorkspaceId: destinationId,
    })
    await expect(
      Promise.resolve(exports.default.retryHandoff(proposal.handoffKey)),
    ).rejects.toThrow('handoff_confirmation_required')
  })

  it('prevents editing destination after a failed attempt and loses authority on reassignment', async () => {
    const requestId = uuidv7()
    const proposal = await propose(requestId, {
      action: 'send',
      requestText: '再試行対象',
      workspaceIds: [destinationId],
      selectedWorkspaceId: destinationId,
    })
    await management
      .prepare(
        "UPDATE handoffs SET state = 'failed', result_workspace_id = ?, error = 'boom' WHERE handoff_key = ?",
      )
      .bind(destinationId, proposal.handoffKey)
      .run()
    const failed = await getHandoff(management, proposal.handoffKey)
    if (failed === undefined) throw new Error('missing handoff')
    const another = await exports.default.createWorkspace({
      requestId: uuidv7(),
      name: '別室',
      instructions: '',
      memberIds: [other],
    })
    await expect(
      Promise.resolve(
        exports.default.updateHandoff(proposal.handoffKey, {
          expectedRevision: failed.revision,
          selectedWorkspaceId: another.workspaceId,
          workspaceIds: [another.workspaceId],
        }),
      ),
    ).rejects.toThrow('handoff_conflict')
    const retried = await exports.default.retryHandoff(proposal.handoffKey, {
      expectedRevision: failed.revision,
    })
    expect(retried.state).toBe('sent')
    expect(retried.resultWorkspaceId).toBe(destinationId)
    const second = await propose(uuidv7(), {
      action: 'open',
      requestText: '開く',
      workspaceIds: [destinationId],
      selectedWorkspaceId: destinationId,
    })
    const state = await mainAgentState(management, Date.now())
    await setMainAgent(
      management,
      {
        agentId: other,
        ...(state.agentId === undefined ? {} : { expectedAgentId: state.agentId }),
        expectedGeneration: state.generation,
      },
      Date.now(),
    )
    await expect(
      Promise.resolve(
        exports.default.confirmHandoff(second.handoffKey, { expectedRevision: second.revision }),
      ),
    ).rejects.toThrow('handoff_authority_lost')
    const latest = await mainAgentState(management, Date.now())
    await setMainAgent(
      management,
      {
        agentId: main,
        ...(latest.agentId === undefined ? {} : { expectedAgentId: latest.agentId }),
        expectedGeneration: latest.generation,
      },
      Date.now(),
    )
  })

  it('keeps main in initial new workspace proposal but allows explicit update removal before confirmation', async () => {
    const requestId = uuidv7()
    const proposal = await propose(requestId, {
      action: 'open',
      requestText: '新規作成',
      newWorkspace: { name: '初期メンバー確認', instructions: '', memberIds: [other] },
    })
    expect(proposal.newWorkspace?.memberIds.toSorted()).toEqual([main, other].toSorted())
    const updated = await exports.default.updateHandoff(proposal.handoffKey, {
      expectedRevision: proposal.revision,
      newWorkspace: { name: '初期メンバー確認', instructions: '', memberIds: [other] },
    })
    expect(updated.newWorkspace?.memberIds).toEqual([other])
    const opened = await exports.default.confirmHandoff(proposal.handoffKey, {
      expectedRevision: updated.revision,
    })
    expect(opened.state).toBe('opened')
    const created = await findWorkspaceById(management, opened.resultWorkspaceId ?? '')
    expect(created?.memberIds).toEqual([other])
  })

  it('rejects updates after failed/sending, retry from proposed, and mixed new/existing edits', async () => {
    const requestId = uuidv7()
    const proposal = await propose(requestId, {
      action: 'send',
      requestText: '更新不可対象',
      workspaceIds: [destinationId],
      selectedWorkspaceId: destinationId,
    })
    await expect(
      Promise.resolve(exports.default.retryHandoff(proposal.handoffKey, {})),
    ).rejects.toThrow('handoff_confirmation_required')
    await expect(
      Promise.resolve(
        exports.default.updateHandoff(proposal.handoffKey, {
          expectedRevision: proposal.revision,
          newWorkspace: { name: '混在不可', instructions: '', memberIds: [other] },
        }),
      ),
    ).rejects.toThrow('handoff_conflict')
    await management
      .prepare("UPDATE handoffs SET state = 'failed', error = 'x' WHERE handoff_key = ?")
      .bind(proposal.handoffKey)
      .run()
    await expect(
      Promise.resolve(
        exports.default.updateHandoff(proposal.handoffKey, {
          expectedRevision: proposal.revision,
          requestText: '別本文',
        }),
      ),
    ).rejects.toThrow('handoff_conflict')
  })

  const savedPosts = [
    { context: 'Summary: 前提条件', matches: true },
    { context: '前提条件', matches: true },
    { context: '別の条件', matches: false },
    { context: '前提条件', content: '別の依頼', matches: false },
  ]
  it.each(savedPosts)('checks the committed post %o before recovering a receipt', async (post) => {
    const proposal = await propose(uuidv7(), {
      action: 'send',
      requestText: `要約付きで再試行: ${post.context}`,
      summary: '前提条件',
      workspaceIds: [destinationId],
      selectedWorkspaceId: destinationId,
    })
    const original = await exports.default.sendWorkspaceMessage(destinationId, {
      requestId: `handoff-send-${proposal.handoffKey}`,
      content: post.content ?? proposal.requestText,
      context: post.context,
    })
    await management
      .prepare("UPDATE handoffs SET state = 'failed' WHERE handoff_key = ?")
      .bind(proposal.handoffKey)
      .run()
    const retried = await exports.default.retryHandoff(proposal.handoffKey, {
      expectedRevision: proposal.revision,
    })
    if (post.matches) {
      expect(retried).toMatchObject({ state: 'sent', resultMessageId: original.message.messageId })
    } else {
      expect(retried.state).toBe('failed')
      expect(retried.resultMessageId).toBeUndefined()
    }
    const timeline = await exports.default.workspaceTimeline(destinationId, {})
    expect(
      timeline.messages.filter((message) => message.requestId === original.message.requestId),
    ).toEqual([original.message])
  })

  it('sends one message when a committed send is retried after a failed receipt save', async () => {
    const requestId = uuidv7()
    const proposal = await propose(requestId, {
      action: 'send',
      requestText: '一度だけ届く',
      workspaceIds: [destinationId],
      selectedWorkspaceId: destinationId,
    })
    const original = handoffRepository.updateHandoff
    let failedOnce = false
    const spy = vi
      .spyOn(handoffRepository, 'updateHandoff')
      .mockImplementation(async (db, record, rev) => {
        if (record.state === 'sent' && !failedOnce) {
          failedOnce = true
          throw new Error('receipt save failed')
        }
        return original(db, record, rev)
      })
    try {
      const first = await exports.default.confirmHandoff(proposal.handoffKey, {
        expectedRevision: proposal.revision,
      })
      expect(first.state).toBe('failed')
      expect(failedOnce).toBe(true)
      const failed = await getHandoff(management, proposal.handoffKey)
      if (failed === undefined) throw new Error('missing handoff')
      const retried = await exports.default.retryHandoff(proposal.handoffKey, {
        expectedRevision: failed.revision,
      })
      expect(retried.state).toBe('sent')
      const persisted = await getHandoff(management, proposal.handoffKey)
      expect(persisted?.state).toBe('sent')
      expect(persisted?.error).toBeUndefined()
      const timeline = await exports.default.workspaceTimeline(destinationId, {})
      expect(
        timeline.messages.filter((message) => message.content === '一度だけ届く'),
      ).toHaveLength(1)
    } finally {
      spy.mockRestore()
    }
  })

  it('clears a previous failure error when a retry opens an existing destination', async () => {
    const proposal = await propose(uuidv7(), {
      action: 'open',
      requestText: '失敗後の再オープン',
      workspaceIds: [destinationId],
      selectedWorkspaceId: destinationId,
    })
    await management
      .prepare(
        "UPDATE handoffs SET state = 'failed', error = 'old-open-error' WHERE handoff_key = ?",
      )
      .bind(proposal.handoffKey)
      .run()
    const failed = await getHandoff(management, proposal.handoffKey)
    if (failed === undefined) throw new Error('missing handoff')
    const opened = await exports.default.retryHandoff(proposal.handoffKey, {
      expectedRevision: failed.revision,
    })
    expect(opened.state).toBe('opened')
    const persisted = await getHandoff(management, proposal.handoffKey)
    expect(persisted?.state).toBe('opened')
    expect(persisted?.error).toBeUndefined()
  })

  it('does not duplicate or redirect when two tabs confirm different candidates concurrently', async () => {
    const first = await exports.default.createWorkspace({
      requestId: uuidv7(),
      name: '並列候補A',
      instructions: '',
      memberIds: [other],
    })
    const second = await exports.default.createWorkspace({
      requestId: uuidv7(),
      name: '並列候補B',
      instructions: '',
      memberIds: [other],
    })
    const proposal = await propose(uuidv7(), {
      action: 'send',
      requestText: '並列送信',
      workspaceIds: [first.workspaceId, second.workspaceId],
    })
    const outcomes = await Promise.allSettled([
      exports.default.confirmHandoff(proposal.handoffKey, {
        expectedRevision: proposal.revision,
        selectedWorkspaceId: first.workspaceId,
      }),
      exports.default.confirmHandoff(proposal.handoffKey, {
        expectedRevision: proposal.revision,
        selectedWorkspaceId: second.workspaceId,
      }),
    ])
    const successes = outcomes
      .filter(
        (
          outcome,
        ): outcome is PromiseFulfilledResult<
          Awaited<ReturnType<typeof exports.default.confirmHandoff>>
        > => outcome.status === 'fulfilled',
      )
      .map((outcome) => outcome.value)
    expect(successes.length).toBeGreaterThan(0)
    for (const outcome of outcomes) {
      if (outcome.status === 'rejected') {
        expect(String(outcome.reason)).toContain('handoff_conflict')
      }
    }
    const winner = successes.find((item) => item.state === 'sent')
    expect(winner?.resultWorkspaceId).toBeTypeOf('string')
    for (const item of successes) {
      if (item.resultWorkspaceId !== undefined)
        expect(item.resultWorkspaceId).toBe(winner?.resultWorkspaceId)
    }
    const firstTimeline = await exports.default.workspaceTimeline(first.workspaceId, {})
    const secondTimeline = await exports.default.workspaceTimeline(second.workspaceId, {})
    const delivered = [...firstTimeline.messages, ...secondTimeline.messages].filter(
      (message) => message.content === '並列送信',
    )
    expect(delivered).toHaveLength(1)
    const actualDestination = firstTimeline.messages.some((m) => m.content === '並列送信')
      ? first.workspaceId
      : second.workspaceId
    expect(winner?.resultWorkspaceId).toBe(actualDestination)
  })

  it('lets the operator edit and send to an active room after another candidate is archived', async () => {
    const archived = await exports.default.createWorkspace({
      requestId: uuidv7(),
      name: '元の候補',
      memberIds: [other],
    })
    const proposal = await propose(uuidv7(), {
      action: 'send',
      requestText: '比較をお願いします',
      workspaceIds: [archived.workspaceId, destinationId],
      selectedWorkspaceId: archived.workspaceId,
    })
    await exports.default.archiveWorkspace(archived.workspaceId, { requestId: uuidv7() })
    const requestText = '編集後の比較依頼です'
    const updated = await exports.default.updateHandoff(proposal.handoffKey, {
      expectedRevision: proposal.revision,
      selectedWorkspaceId: destinationId,
      requestText,
    })
    await expect(
      Promise.resolve(
        exports.default.confirmHandoff(proposal.handoffKey, {
          expectedRevision: updated.revision,
          selectedWorkspaceId: archived.workspaceId,
        }),
      ),
    ).rejects.toThrow('handoff_destination_unavailable')
    const sent = await exports.default.confirmHandoff(proposal.handoffKey, {
      expectedRevision: updated.revision,
    })
    expect(sent).toMatchObject({ state: 'sent', resultWorkspaceId: destinationId })
    const timeline = await exports.default.workspaceTimeline(destinationId, {})
    expect(timeline.messages.filter((message) => message.content === requestText)).toHaveLength(1)
  })

  it('rejects archived destinations and duplicate-name or negated tool confirmation', async () => {
    const archived = await exports.default.createWorkspace({
      requestId: uuidv7(),
      name: 'アーカイブ対象',
      instructions: '',
      memberIds: [other],
    })
    const proposal = await propose(uuidv7(), {
      action: 'send',
      requestText: '本文',
      workspaceIds: [archived.workspaceId],
      selectedWorkspaceId: archived.workspaceId,
    })
    await exports.default.archiveWorkspace(archived.workspaceId, { requestId: uuidv7() })
    await expect(
      Promise.resolve(
        exports.default.confirmHandoff(proposal.handoffKey, {
          expectedRevision: proposal.revision,
        }),
      ),
    ).rejects.toThrow('handoff_destination_unavailable')
    const negated = await propose(uuidv7(), {
      action: 'send',
      requestText: '本文',
      workspaceIds: [destinationId],
      selectedWorkspaceId: destinationId,
    })
    const call = { ...credentialCall(), source: 'system' as const, now: Date.now() }
    await expect(
      Promise.resolve(
        confirmService(call, negated.handoffKey, {
          expectedRevision: negated.revision,
          explicitInput: true,
          authority: {
            sourceAgentId: main,
            sourceRequestId: 'negated',
            sourceInputContent: '移行先ルームに送ってはいけない',
          },
        }),
      ),
    ).rejects.toThrow('handoff_confirmation_required')
    await exports.default.createWorkspace({
      requestId: uuidv7(),
      name: '移行先ルーム',
      instructions: '',
      memberIds: [other],
    })
    const duplicate = await propose(uuidv7(), {
      action: 'send',
      requestText: '本文',
      workspaceIds: [destinationId],
      selectedWorkspaceId: destinationId,
    })
    await expect(
      Promise.resolve(
        confirmService(call, duplicate.handoffKey, {
          expectedRevision: duplicate.revision,
          explicitInput: true,
          authority: {
            sourceAgentId: main,
            sourceRequestId: 'directive',
            sourceInputContent: '移行先ルームに送って：本文',
          },
        }),
      ),
    ).rejects.toThrow('handoff_confirmation_required')
  })

  async function room(name: string) {
    const created = await exports.default.createWorkspace({
      requestId: uuidv7(),
      name,
      instructions: '',
      memberIds: [other],
    })
    return created.workspaceId
  }

  async function proposeSend(workspaceId: string, requestText: string) {
    return propose(uuidv7(), {
      action: 'send',
      requestText,
      workspaceIds: [workspaceId],
      selectedWorkspaceId: workspaceId,
    })
  }

  function confirmDirective(
    proposal: { handoffKey: string; revision: number },
    sourceInputContent: string,
    sourceRequestId = uuidv7(),
  ) {
    return confirmService(
      { ...credentialCall(), source: 'system' as const, now: Date.now() },
      proposal.handoffKey,
      {
        expectedRevision: proposal.revision,
        explicitInput: true,
        authority: { sourceAgentId: main, sourceRequestId, sourceInputContent },
      },
    )
  }

  async function contents(workspaceId: string) {
    const timeline = await exports.default.workspaceTimeline(workspaceId, {})
    return timeline.messages.map((message) => message.content)
  }

  it('requires confirmation when a directive also names another active workspace', async () => {
    const short = await room('Project')
    const long = await room('Project: Rollout')
    const directive = 'send to Project: Rollout: hello'
    const misread = await proposeSend(short, 'Rollout: hello')
    await expect(confirmDirective(misread, directive)).rejects.toThrow(
      'handoff_confirmation_required',
    )
    const intended = await proposeSend(long, 'hello')
    await expect(confirmDirective(intended, directive)).rejects.toThrow(
      'handoff_confirmation_required',
    )
    expect(await contents(short)).toEqual([])
    expect(await contents(long)).toEqual([])
  })

  it('accepts a directive when only an archived workspace shares the name', async () => {
    const archived = await room('Archived namesake')
    await exports.default.archiveWorkspace(archived, { requestId: uuidv7() })
    const active = await room('Archived namesake')
    const proposal = await proposeSend(active, 'hello')
    const sent = await confirmDirective(proposal, 'send to Archived namesake: hello')
    expect(sent).toMatchObject({ state: 'sent', resultWorkspaceId: active })
  })

  it.each([
    '言い方の部屋に送って：本文です。',
    '言い方の部屋へ送ってください: 本文です。',
    '「言い方の部屋」に伝えて：本文です。',
    '言い方の部屋に「本文です。」と送って',
    '言い方の部屋のワークスペースに「本文です。」と伝えておいてください。',
  ])('sends the words the operator wrote out: %s', async (content) => {
    const target = await room('言い方の部屋')
    const proposal = await proposeSend(target, '本文です。')
    expect(await confirmDirective(proposal, content)).toMatchObject({ state: 'sent' })
    expect(await contents(target)).toEqual(['本文です。'])
    await exports.default.archiveWorkspace(target, { requestId: uuidv7() })
  })

  it.each([
    '言い方の部屋に「本文です。」と送らないで',
    '言い方の部屋に「本文です。」と送っていい？',
    '言い方の部屋に「本文です。」と送って。やっぱりやめて',
    '言い方の部屋に「本文です。」と送って、次に「別の文」と送って',
    '言い方の部屋に「別の文」と送って',
    '別の部屋と言い方の部屋に「本文です。」と送って',
    '言い方の部屋に本文ですと送って',
  ])('asks before sending when the words differ: %s', async (content) => {
    const target = await room('言い方の部屋')
    const proposal = await proposeSend(target, '本文です。')
    await expect(confirmDirective(proposal, content)).rejects.toThrow(
      'handoff_confirmation_required',
    )
    expect(await contents(target)).toEqual([])
    await exports.default.archiveWorkspace(target, { requestId: uuidv7() })
  })

  it('opens a workspace asked for politely, but not while another name also fits', async () => {
    const target = await room('開く先')
    const open = () =>
      propose(uuidv7(), {
        action: 'open',
        requestText: '開いて',
        summary: '開く',
        workspaceIds: [target],
        selectedWorkspaceId: target,
      })
    for (const content of ['開く先を開いてください。', '「開く先」の部屋を開いて'])
      expect(await confirmDirective(await open(), content)).toMatchObject({ state: 'opened' })
    await expect(confirmDirective(await open(), '開く先を開いて消して')).rejects.toThrow(
      'handoff_confirmation_required',
    )
    await room('開く先の部屋')
    await expect(confirmDirective(await open(), '開く先の部屋を開いて')).rejects.toThrow(
      'handoff_confirmation_required',
    )
  })

  it('finds workspaces and members by name', async () => {
    const [first, second] = [await room('同じ名前'), await room('同じ名前')]
    const single = await room('一つだけ')
    const resolve = (input: Partial<HandoffProposalInput>) =>
      resolveHandoffNames(management, { action: 'send', requestText: '本文', ...input })
    expect((await resolve({ workspaceIds: ['一つだけ'] })).workspaceIds).toEqual([single])
    expect((await resolve({ selectedWorkspaceId: '一つだけ' })).selectedWorkspaceId).toBe(single)
    const same = await resolve({ workspaceIds: ['同じ名前'], selectedWorkspaceId: '同じ名前' })
    expect(new Set(same.workspaceIds)).toEqual(new Set([first, second]))
    expect(same.selectedWorkspaceId).toBeUndefined()

    const reused = await resolve({ newWorkspace: { name: '一つだけ' } })
    expect(reused).toEqual({ action: 'send', requestText: '本文', workspaceIds: [single] })
    const separate = await resolve({ newWorkspace: { name: '一つだけ', memberIds: [main] } })
    expect(separate.newWorkspace).toEqual({ name: '一つだけ', memberIds: [main] })

    const name = `企画 ${uuidv7()}`
    const member = await newAgentId()
    await exports.default.renameAgent(member, { displayName: name })
    const created = await resolve({ newWorkspace: { name: '新しい部屋', memberIds: [name, main] } })
    expect(created.newWorkspace).toEqual({ name: '新しい部屋', memberIds: [member, main] })

    await expect(resolve({})).rejects.toThrow('handoff_destination_required: call this tool again')
    await expect(resolve({ workspaceIds: ['無い部屋'] })).rejects.toThrow('"無い部屋"')
    await expect(
      resolve({ newWorkspace: { name: '新しい部屋', memberIds: ['いない人'] } }),
    ).rejects.toThrow('handoff_ineligible_recipient: no available agent is named "いない人"')
  })

  it('lets one directive confirm one handoff', async () => {
    const target = await room('Single use')
    const first = await proposeSend(target, 'once')
    const second = await proposeSend(target, 'once')
    const directive = 'send to Single use: once'
    const requestId = uuidv7()
    const outcomes = await Promise.allSettled([
      confirmDirective(first, directive, requestId),
      confirmDirective(second, directive, requestId),
    ])
    expect(outcomes.filter((outcome) => outcome.status === 'fulfilled')).toHaveLength(1)
    expect(await contents(target)).toEqual(['once'])
    const repeated = await proposeSend(target, 'once')
    expect((await confirmDirective(repeated, directive)).state).toBe('sent')
  })

  it('does not claim a directive when the UI has already started sending', async () => {
    const target = await room('UI race')
    const first = await proposeSend(target, 'race')
    const second = await proposeSend(target, 'race')
    const requestId = uuidv7()
    const directive = 'send to UI race: race'
    const original = handoffRepository.startDirectedHandoff
    using start = vi
      .spyOn(handoffRepository, 'startDirectedHandoff')
      .mockImplementationOnce(async (db, record, revision, authority, source) => {
        expect(await handoffRepository.updateHandoff(db, record, revision)).toBe(true)
        return original(db, record, revision, authority, source)
      })
    expect((await confirmDirective(first, directive, requestId)).state).toBe('sending')
    expect(start).toHaveBeenCalledOnce()
    expect((await confirmDirective(second, directive, requestId)).state).toBe('sent')
    expect(await contents(target)).toEqual(['race'])
  })

  it('keeps a directive usable when an edit wins the revision race', async () => {
    const target = await room('Race target')
    const edited = await proposeSend(target, 'race')
    const other = await proposeSend(target, 'race')
    const directive = 'send to Race target: race'
    const requestId = uuidv7()
    const original = handoffRepository.startDirectedHandoff
    const spy = vi
      .spyOn(handoffRepository, 'startDirectedHandoff')
      .mockImplementationOnce(async (...args) => {
        await exports.default.updateHandoff(edited.handoffKey, {
          expectedRevision: edited.revision,
          requestText: 'edited',
        })
        return original(...args)
      })
    try {
      await expect(confirmDirective(edited, directive, requestId)).rejects.toThrow(
        'handoff_conflict',
      )
    } finally {
      spy.mockRestore()
    }
    expect((await confirmDirective(other, directive, requestId)).state).toBe('sent')
    expect(await contents(target)).toEqual(['race'])
  })

  it('keeps a posted receipt and recipient recovery when membership changes during delivery', async () => {
    const target = await room('Member race')
    const proposal = await proposeSend(target, 'Check for replies')
    const original = consistency.listAgentStatuses
    using statuses = vi
      .spyOn(consistency, 'listAgentStatuses')
      .mockImplementationOnce(async (...args) => {
        await exports.default.changeWorkspaceMembers(target, {
          requestId: uuidv7(),
          memberIds: [other, main],
        })
        return original(...args)
      })
    const receipt = await exports.default.confirmHandoff(proposal.handoffKey, {
      expectedRevision: proposal.revision,
    })
    expect(statuses).toHaveBeenCalled()
    expect(receipt).toMatchObject({
      state: 'sent',
      needsMemberSelection: true,
      resultWorkspaceId: target,
    })
    const history = await exports.default.workspaceTimeline(target, {})
    expect(history.messages).toHaveLength(1)
    expect(history.turns).toEqual([])
    expect(receipt.resultMessageId).toBe(history.messages[0]?.messageId)
    expect(await exports.default.retryHandoff(proposal.handoffKey)).toEqual(receipt)
    expect(await contents(target)).toEqual(['Check for replies'])
  })

  it('sends an acknowledgement to a workspace where members need a mention', async () => {
    const target = await room('Mention only')
    await exports.default.setWorkspaceMemberParticipation(target, {
      requestId: uuidv7(),
      agentId: other,
      participation: 'mentioned',
    })
    const proposal = await proposeSend(target, 'ありがとう')
    const sent = await exports.default.confirmHandoff(proposal.handoffKey, {
      expectedRevision: proposal.revision,
    })
    expect(sent.state).toBe('sent')
    expect(await contents(target)).toEqual(['ありがとう'])
  })

  it('recovers the receipt of a committed send after the workspace is archived', async () => {
    const target = await room('Archived after send')
    const proposal = await proposeSend(target, 'committed')
    const original = handoffRepository.updateHandoff
    const spy = vi
      .spyOn(handoffRepository, 'updateHandoff')
      .mockImplementation(async (db, record, revision) => {
        if (record.state === 'sent') throw new Error('receipt save failed')
        return original(db, record, revision)
      })
    try {
      const failed = await exports.default.confirmHandoff(proposal.handoffKey, {
        expectedRevision: proposal.revision,
      })
      expect(failed.state).toBe('failed')
    } finally {
      spy.mockRestore()
    }
    const unsent = await proposeSend(target, 'never committed')
    await management
      .prepare("UPDATE handoffs SET state = 'failed', error = 'x' WHERE handoff_key = ?")
      .bind(unsent.handoffKey)
      .run()
    await exports.default.archiveWorkspace(target, { requestId: uuidv7() })
    expect((await exports.default.retryHandoff(proposal.handoffKey)).state).toBe('sent')
    expect((await exports.default.retryHandoff(unsent.handoffKey)).state).toBe('failed')
    expect(await contents(target)).toEqual(['committed'])
  })

  it('validates handoff schemas with workspace bounds and removes empty summaries', async () => {
    expect(() =>
      parseInput(HandoffProposalInputSchema, {
        action: 'send',
        requestText: '本文',
        workspaceIds: Array.from({ length: 6 }, () => uuidv7()),
      }),
    ).toThrow()
    expect(() =>
      parseInput(HandoffProposalInputSchema, {
        action: 'send',
        requestText: '本文',
        workspaceIds: ['not-a-uuid'],
      }),
    ).toThrow()
    expect(() =>
      parseInput(HandoffProposalInputSchema, {
        action: 'send',
        requestText: '本文',
        newWorkspace: { name: 'x'.repeat(101), memberIds: [other] },
      }),
    ).toThrow()
    const requestId = uuidv7()
    const proposal = await propose(requestId, {
      action: 'send',
      requestText: '要約なし送信',
      summary: '一時要約',
      workspaceIds: [destinationId],
      selectedWorkspaceId: destinationId,
    })
    const updated = await exports.default.updateHandoff(proposal.handoffKey, {
      expectedRevision: proposal.revision,
      summary: '',
    })
    expect(updated.summary).toBeUndefined()
    const sent = await exports.default.confirmHandoff(proposal.handoffKey, {
      expectedRevision: updated.revision,
    })
    expect(sent.state).toBe('sent')
    const timeline = await exports.default.workspaceTimeline(destinationId, {})
    const delivered = timeline.messages.find((message) => message.content === '要約なし送信')
    expect(delivered?.context).toBeUndefined()
  })

  it('rejects mixing new and existing destinations and enforces member limits after adding main', async () => {
    await expect(
      Promise.resolve(
        propose(uuidv7(), {
          action: 'open',
          requestText: '混在',
          workspaceIds: [destinationId],
          newWorkspace: { name: '混在提案', memberIds: [other] },
        }),
      ),
    ).rejects.toThrow('handoff_destination_required')
    const many = await Promise.all(Array.from({ length: 50 }, async () => newAgentId()))
    await expect(
      Promise.resolve(
        propose(uuidv7(), {
          action: 'open',
          requestText: '多すぎる',
          newWorkspace: { name: '上限超過', memberIds: many },
        }),
      ),
    ).rejects.toThrow('handoff_too_many_members')
  })

  it('finds receipts across more than twenty request ids in one bounded query', async () => {
    const ids = Array.from({ length: 21 }, () => uuidv7())
    const last = ids.at(-1)
    if (last === undefined) throw new Error('missing request id')
    const proposal = await propose(last, {
      action: 'open',
      requestText: '古い依頼',
      workspaceIds: [destinationId],
      selectedWorkspaceId: destinationId,
    })
    const receipts = await handoffReceiptsForRequests(management, main, ids)
    expect(receipts.map((item) => item.handoffKey)).toContain(proposal.handoffKey)
  })
})
