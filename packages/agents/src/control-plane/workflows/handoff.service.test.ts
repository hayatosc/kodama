import { exports } from 'cloudflare:workers'
import { beforeAll, describe, expect, it } from 'vite-plus/test'
import { uuidv7 } from '../../lib/uuid.ts'
import { management, newAgentId } from '../../testing/management.ts'
import { mainAgentState, setMainAgent } from '../main-agent.repository.ts'
import { getHandoff } from '../handoff.repository.ts'
import { findWorkspaceById } from '../workspace.repository.ts'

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

  it('requires explicit directive for tool confirmation and sends only minimal request text', async () => {
    const requestId = uuidv7()
    const proposal = await exports.default.proposeHandoff(main, requestId, {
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
    expect(sent.receiptMessageId).toBeTypeOf('string')
    expect(sent.destinationLink).toBe(
      `/workspaces/${destinationId}?message=${sent.receiptMessageId ?? ''}`,
    )
    const history = await exports.default.workspaceTimeline(destinationId, {})
    expect(history.messages.map((entry) => entry.content)).toContain('次の調査をお願いします')
    expect(history.messages.map((entry) => entry.content)).not.toContain('調査依頼')
    expect(history.messages[0]?.context).toContain('Summary: 調査依頼')
    expect(history.messages[0]?.context).toContain(`/?agent=${main}&request=${requestId}`)
    const receipts = await exports.default.workspaceHandoffReceipts(main, requestId)
    expect(receipts.map((item) => item.handoffKey)).toContain(proposal.handoffKey)
  })

  it('sends only the body for an explicit destination directive and restores source DM context', async () => {
    const requestId = uuidv7()
    const proposal = await exports.default.proposeHandoff(main, requestId, {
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
    expect(delivered?.context).toContain('Summary: 要約は別context')
    expect(delivered?.context).toContain(`Source DM: /?agent=${main}&request=${requestId}`)
  })

  it('does not overwrite an existing handoff key with a different proposal', async () => {
    const requestId = uuidv7()
    await exports.default.proposeHandoff(main, requestId, {
      action: 'open',
      requestText: '開いて',
      workspaceIds: [destinationId],
      selectedWorkspaceId: destinationId,
    })
    await expect(
      Promise.resolve(
        exports.default.proposeHandoff(main, requestId, {
          action: 'open',
          requestText: '別の本文',
          workspaceIds: [destinationId],
          selectedWorkspaceId: destinationId,
        }),
      ),
    ).rejects.toThrow('handoff_conflict')
  })

  it('creates a new workspace without joining the main agent and opens its link', async () => {
    const requestId = uuidv7()
    const proposal = await exports.default.proposeHandoff(main, requestId, {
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
    const proposal = await exports.default.proposeHandoff(main, uuidv7(), {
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
    const proposal = await exports.default.proposeHandoff(main, requestId, {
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
    const second = await exports.default.proposeHandoff(main, uuidv7(), {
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
  })
})
