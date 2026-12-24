import { exports } from 'cloudflare:workers'
import { beforeAll, describe, expect, it, vi } from 'vite-plus/test'
import * as v from 'valibot'
import { uuidv7 } from '../lib/uuid.ts'
import { management, newAgentId } from '../testing/management.ts'
import { waitForAnswer } from '../testing/rpc.ts'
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
    vi.mocked(fetch).mockImplementationOnce(async () =>
      toolCallResponse({
        name: 'propose_handoff',
        arguments: {
          action: 'send',
          requestText: '本文だけ',
          workspaceIds: workspaceId,
          selectedWorkspaceId: workspaceId,
        },
      }),
    )
    const proposeRequest = crypto.randomUUID()
    await exports.default.sendMessage(main, {
      requestId: proposeRequest,
      content: 'ハンドオフを提案して',
    })
    await waitForAnswer(main, proposeRequest)
    const proposedRaw = toolOutputs(requestBody(vi.mocked(fetch).mock.calls.at(-1)?.[1])).at(-1)
    if (proposedRaw === undefined) throw new Error('Missing propose output')
    const proposed = v.parse(HandoffSchema, JSON.parse(proposedRaw))
    vi.mocked(fetch).mockImplementationOnce(async () =>
      toolCallResponse({
        name: 'confirm_handoff',
        arguments: { handoffKey: proposed.handoffKey, expectedRevision: proposed.revision },
      }),
    )
    const confirmRequest = crypto.randomUUID()
    await exports.default.sendMessage(main, {
      requestId: confirmRequest,
      content: 'ハンドオフ先に送って：本文だけ',
    })
    await waitForAnswer(main, confirmRequest)
    const confirmedRaw = toolOutputs(requestBody(vi.mocked(fetch).mock.calls.at(-1)?.[1])).at(-1)
    if (confirmedRaw === undefined) throw new Error('Missing confirm output')
    const confirmed = v.parse(HandoffSchema, JSON.parse(confirmedRaw))
    expect(confirmed.state).toBe('sent')
    const timeline = await exports.default.workspaceTimeline(workspaceId, {})
    const delivered = timeline.messages.filter((message) => message.content === '本文だけ')
    expect(delivered).toHaveLength(1)
    expect(delivered[0]?.context).toContain('Source DM:')
  })

  it('proposes and confirms open through the main operator DM tool loop with explicit input', async () => {
    vi.mocked(fetch).mockImplementationOnce(async () =>
      toolCallResponse({
        name: 'propose_handoff',
        arguments: {
          action: 'open',
          requestText: 'ハンドオフ先を開く',
          workspaceIds: workspaceId,
          selectedWorkspaceId: workspaceId,
        },
      }),
    )
    const proposeRequest = crypto.randomUUID()
    await exports.default.sendMessage(main, {
      requestId: proposeRequest,
      content: 'ハンドオフを提案して',
    })
    await waitForAnswer(main, proposeRequest)
    const proposedRaw = toolOutputs(requestBody(vi.mocked(fetch).mock.calls.at(-1)?.[1])).at(-1)
    if (proposedRaw === undefined) throw new Error('Missing propose output')
    const proposed = v.parse(HandoffSchema, JSON.parse(proposedRaw))
    expect(proposed.state).toBe('proposed')

    vi.mocked(fetch).mockImplementationOnce(async () =>
      toolCallResponse({
        name: 'confirm_handoff',
        arguments: { handoffKey: proposed.handoffKey, expectedRevision: proposed.revision },
      }),
    )
    const confirmRequest = crypto.randomUUID()
    await exports.default.sendMessage(main, {
      requestId: confirmRequest,
      content: 'ハンドオフ先を開いて',
    })
    await waitForAnswer(main, confirmRequest)
    const confirmedRaw = toolOutputs(requestBody(vi.mocked(fetch).mock.calls.at(-1)?.[1])).at(-1)
    if (confirmedRaw === undefined) throw new Error('Missing confirm output')
    const confirmed = v.parse(HandoffSchema, JSON.parse(confirmedRaw))
    expect(confirmed.state).toBe('opened')
  })

  it('sends only the body from an explicit destination directive through the tool loop', async () => {
    vi.mocked(fetch).mockImplementationOnce(async () =>
      toolCallResponse({
        name: 'propose_handoff',
        arguments: {
          action: 'send',
          requestText: '調査を再開して',
          workspaceIds: workspaceId,
          selectedWorkspaceId: workspaceId,
        },
      }),
    )
    const proposeRequest = crypto.randomUUID()
    await exports.default.sendMessage(main, {
      requestId: proposeRequest,
      content: 'ハンドオフを提案して',
    })
    await waitForAnswer(main, proposeRequest)
    const proposedRaw = toolOutputs(requestBody(vi.mocked(fetch).mock.calls.at(-1)?.[1])).at(-1)
    if (proposedRaw === undefined) throw new Error('Missing propose output')
    const proposed = v.parse(HandoffSchema, JSON.parse(proposedRaw))

    vi.mocked(fetch).mockImplementationOnce(async () =>
      toolCallResponse({
        name: 'confirm_handoff',
        arguments: { handoffKey: proposed.handoffKey, expectedRevision: proposed.revision },
      }),
    )
    const confirmRequest = crypto.randomUUID()
    await exports.default.sendMessage(main, {
      requestId: confirmRequest,
      content: 'ハンドオフ先に送って：調査を再開して',
    })
    await waitForAnswer(main, confirmRequest)
    const confirmedRaw = toolOutputs(requestBody(vi.mocked(fetch).mock.calls.at(-1)?.[1])).at(-1)
    if (confirmedRaw === undefined) throw new Error('Missing confirm output')
    const confirmed = v.parse(HandoffSchema, JSON.parse(confirmedRaw))
    expect(confirmed.state).toBe('sent')
    const history = await exports.default.workspaceTimeline(workspaceId, {})
    expect(history.messages.map((entry) => entry.content)).toContain('調査を再開して')
    expect(history.messages.map((entry) => entry.content)).not.toContain('ハンドオフ先に送って')
  })
})
