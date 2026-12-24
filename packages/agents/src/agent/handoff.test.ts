import { exports } from 'cloudflare:workers'
import { beforeAll, describe, expect, it, vi } from 'vite-plus/test'
import * as v from 'valibot'
import { uuidv7 } from '../lib/uuid.ts'
import { management, newAgentId } from '../testing/management.ts'
import { mockToolCall, toolOutputsFor, waitForAnswer } from '../testing/rpc.ts'
import { requestBody, toolCallResponse, toolOutputs } from '../testing/model.ts'
import { useMockModel } from '../testing/rpc.ts'
import { mainAgentState, setMainAgent } from '../control-plane/main-agent.repository.ts'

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
})
