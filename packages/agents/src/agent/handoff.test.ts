import { runInDurableObject } from 'cloudflare:test'
import { env, exports } from 'cloudflare:workers'
import { beforeAll, describe, expect, it, vi } from 'vite-plus/test'
import * as v from 'valibot'
import { uuidv7 } from '../lib/uuid.ts'
import { desiredSettings, management, newAgentId, updateSettings } from '../testing/management.ts'
import { toolCallResponse } from '../testing/model.ts'
import { mockToolCall, toolOutputsFor, useMockModel, waitForAnswer } from '../testing/rpc.ts'
import { mainAgentState, setMainAgent } from '../control-plane/main-agent.repository.ts'
import { getHandoff } from '../control-plane/handoff.repository.ts'
import { setAlarm } from './runtime/alarms.ts'

useMockModel()

const HandoffSchema = v.object({
  handoffKey: v.string(),
  state: v.string(),
  revision: v.number(),
})

describe('workspace handoff tools', () => {
  let main: string
  let other: string
  let workspaceId: string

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
    const created = await exports.default.createWorkspace({
      requestId: uuidv7(),
      name: 'ハンドオフ先',
      instructions: '移行先',
      memberIds: [other],
    })
    workspaceId = created.workspaceId
  })

  it('requires an operator directive before requesting approval to hand off a message', async () => {
    const settings = await desiredSettings(main)
    await updateSettings(main, { toolPolicy: { propose_handoff: 'ask' } })
    try {
      const requestId = uuidv7()
      const marker = `Send this message ${requestId}`
      mockToolCall(marker, {
        name: 'propose_handoff',
        arguments: {
          action: 'send',
          requestText: marker,
          workspaceIds: workspaceId,
          selectedWorkspaceId: workspaceId,
        },
      })
      await env.AGENTS.getByName(other).sendTo(main, { requestId, content: marker })
      await waitForAnswer(main, requestId)
      expect(toolOutputsFor(marker).at(-1)).toContain('handoff_forbidden')
      expect((await exports.default.pendingApprovals(main)).calls).toHaveLength(0)
    } finally {
      await updateSettings(main, { toolPolicy: settings.toolPolicy ?? {} })
    }
  })

  it('delivers only the body once for an explicit send directive through the tool loop', async () => {
    const proposeRequest = crypto.randomUUID()
    const proposeMarker = `提案 ${proposeRequest}`
    mockToolCall(proposeMarker, {
      name: 'propose_handoff',
      arguments: {
        action: 'send',
        requestText: '本文だけ',
        workspaceIds: workspaceId,
        selectedWorkspaceId: workspaceId,
      },
    })
    await exports.default.sendMessage(main, {
      requestId: proposeRequest,
      content: proposeMarker,
    })
    await waitForAnswer(main, proposeRequest)
    const proposedRaw = toolOutputsFor(proposeMarker).at(-1)
    if (proposedRaw === undefined) throw new Error('Missing propose output')
    const proposed = v.parse(HandoffSchema, JSON.parse(proposedRaw))
    const settings = await desiredSettings(main)
    await updateSettings(main, { toolPolicy: { confirm_handoff: 'ask', list_handoffs: 'ask' } })
    try {
      for (const call of [
        { name: 'list_handoffs', arguments: {} },
        {
          name: 'confirm_handoff',
          arguments: { handoffKey: proposed.handoffKey, expectedRevision: proposed.revision },
        },
      ]) {
        const requestId = uuidv7()
        const marker = `Check proposal ${requestId}`
        mockToolCall(marker, call)
        await env.AGENTS.getByName(other).sendTo(main, { requestId, content: marker })
        await waitForAnswer(main, requestId)
        expect(toolOutputsFor(marker).at(-1)).toContain('handoff_forbidden')
        expect((await exports.default.pendingApprovals(main)).calls).toHaveLength(0)
      }
      const before = await exports.default.workspaceTimeline(workspaceId, {})
      expect(before.messages.some((message) => message.content === '本文だけ')).toBe(false)
    } finally {
      await updateSettings(main, { toolPolicy: settings.toolPolicy ?? {} })
    }
    const confirmRequest = crypto.randomUUID()
    const confirmMarker = 'ハンドオフ先に送って：本文だけ'
    mockToolCall(confirmMarker, {
      name: 'confirm_handoff',
      arguments: { handoffKey: proposed.handoffKey, expectedRevision: proposed.revision },
    })
    await exports.default.sendMessage(main, {
      requestId: confirmRequest,
      content: confirmMarker,
    })
    await waitForAnswer(main, confirmRequest)
    const confirmedRaw = toolOutputsFor(confirmMarker).at(-1)
    if (confirmedRaw === undefined) throw new Error('Missing confirm output')
    const confirmed = v.parse(HandoffSchema, JSON.parse(confirmedRaw))
    expect(confirmed.state).toBe('sent')
    const timeline = await exports.default.workspaceTimeline(workspaceId, {})
    const delivered = timeline.messages.filter((message) => message.content === '本文だけ')
    expect(delivered).toHaveLength(1)
    expect(delivered[0]?.context).toBeUndefined()
  })

  it('rewrites only the selected proposal, keeping the chosen room even when names match', async () => {
    const second = await exports.default.createWorkspace({
      requestId: uuidv7(),
      name: 'ハンドオフ先',
      memberIds: [other],
    })
    const propose = async (rewrite?: { handoffKey: string; revision: number }) => {
      const requestId = crypto.randomUUID()
      const content = `依頼 ${requestId}`
      mockToolCall(content, {
        name: 'propose_handoff',
        arguments: {
          action: 'send',
          workspaceIds: rewrite ? workspaceId : `${workspaceId},${second.workspaceId}`,
          selectedWorkspaceId: workspaceId,
          requestText: content,
          ...(!rewrite && { summary: '前提' }),
        },
      })
      await exports.default.sendMessage(main, {
        requestId,
        content,
        ...(rewrite && {
          handoffRewrite: {
            handoffKey: rewrite.handoffKey,
            expectedRevision: rewrite.revision,
            selectedWorkspaceId: second.workspaceId,
          },
        }),
      })
      await waitForAnswer(main, requestId)
      const raw = toolOutputsFor(content).at(-1)
      if (!raw) throw new Error('Missing proposal')
      return v.parse(HandoffSchema, JSON.parse(raw))
    }
    const original = await propose()
    const untouched = await propose()
    const revised = await propose(original)
    expect(await getHandoff(management, original.handoffKey)).toMatchObject({
      state: 'dismissed',
      revision: 2,
    })
    expect(await getHandoff(management, untouched.handoffKey)).toMatchObject({ state: 'proposed' })
    expect(await getHandoff(management, revised.handoffKey)).toMatchObject({
      state: 'proposed',
      selectedWorkspaceId: second.workspaceId,
      summary: '前提',
    })
    await expect(
      Promise.resolve(
        exports.default.confirmHandoff(original.handoffKey, {
          expectedRevision: original.revision,
        }),
      ),
    ).rejects.toThrow('handoff_conflict')
    expect((await exports.default.workspaceTimeline(second.workspaceId, {})).messages).toHaveLength(
      0,
    )
    await exports.default.updateWorkspace(second.workspaceId, {
      requestId: uuidv7(),
      name: '別の引き継ぎ先',
    })
  })

  it('proposes and confirms open through the main operator DM tool loop with explicit input', async () => {
    const proposeRequest = crypto.randomUUID()
    const proposeMarker = `提案 ${proposeRequest}`
    mockToolCall(proposeMarker, {
      name: 'propose_handoff',
      arguments: {
        action: 'open',
        requestText: 'ハンドオフ先を開く',
        workspaceIds: workspaceId,
        selectedWorkspaceId: workspaceId,
      },
    })
    await exports.default.sendMessage(main, {
      requestId: proposeRequest,
      content: proposeMarker,
    })
    await waitForAnswer(main, proposeRequest)
    const proposedRaw = toolOutputsFor(proposeMarker).at(-1)
    if (proposedRaw === undefined) throw new Error('Missing propose output')
    const proposed = v.parse(HandoffSchema, JSON.parse(proposedRaw))
    expect(proposed.state).toBe('proposed')

    const confirmRequest = crypto.randomUUID()
    const confirmMarker = 'ハンドオフ先を開いて'
    mockToolCall(confirmMarker, {
      name: 'confirm_handoff',
      arguments: { handoffKey: proposed.handoffKey, expectedRevision: proposed.revision },
    })
    await exports.default.sendMessage(main, {
      requestId: confirmRequest,
      content: confirmMarker,
    })
    await waitForAnswer(main, confirmRequest)
    const confirmedRaw = toolOutputsFor(confirmMarker).at(-1)
    if (confirmedRaw === undefined) throw new Error('Missing confirm output')
    const confirmed = v.parse(HandoffSchema, JSON.parse(confirmedRaw))
    expect(confirmed.state).toBe('opened')
  })

  it('confirms from the original directive after the operator approves the call', async () => {
    const proposeRequest = crypto.randomUUID()
    const proposeMarker = `提案 ${proposeRequest}`
    mockToolCall(proposeMarker, {
      name: 'propose_handoff',
      arguments: {
        action: 'send',
        requestText: '承認後の本文',
        workspaceIds: workspaceId,
        selectedWorkspaceId: workspaceId,
      },
    })
    await exports.default.sendMessage(main, { requestId: proposeRequest, content: proposeMarker })
    await waitForAnswer(main, proposeRequest)
    const proposedRaw = toolOutputsFor(proposeMarker).at(-1)
    if (proposedRaw === undefined) throw new Error('Missing propose output')
    const proposed = v.parse(HandoffSchema, JSON.parse(proposedRaw))

    const settings = await desiredSettings(main)
    await updateSettings(main, { toolPolicy: { confirm_handoff: 'ask' } })
    try {
      const call = {
        name: 'confirm_handoff',
        arguments: { handoffKey: proposed.handoffKey, expectedRevision: proposed.revision },
      }
      const requestId = crypto.randomUUID()
      const directive = 'ハンドオフ先に送って：承認後の本文'
      mockToolCall(directive, call)
      await exports.default.sendMessage(main, { requestId, content: directive })
      await waitForAnswer(main, requestId)
      const [pending] = await exports.default.deferredCalls(main)
      if (!pending) throw new Error('Expected pending deferred call')
      expect((await getHandoff(management, proposed.handoffKey))?.state).toBe('proposed')
      vi.mocked(fetch).mockImplementationOnce(async () => toolCallResponse(call))
      await exports.default.resolveDeferredCall(main, {
        approvalId: pending.approvalId,
        decision: 'approve',
      })
      await runInDurableObject(env.AGENTS.getByName(main), async (instance, state) => {
        await setAlarm(state.storage, 'inbox', Date.now() - 1)
        await instance.alarm()
      })
      await vi.waitFor(async () =>
        expect((await getHandoff(management, proposed.handoffKey))?.state).toBe('sent'),
      )
    } finally {
      await updateSettings(main, { toolPolicy: settings.toolPolicy ?? {} })
    }
  })
})
