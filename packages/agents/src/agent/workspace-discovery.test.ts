import { exports } from 'cloudflare:workers'
import { beforeAll, describe, expect, it } from 'vite-plus/test'
import * as v from 'valibot'
import { uuidv7 } from '../lib/uuid.ts'
import { management, newAgentId } from '../testing/management.ts'
import { invokeTool, useMockModel } from '../testing/rpc.ts'
import {
  isMainAgent,
  mainAgentState,
  setMainAgent,
} from '../control-plane/main-agent.repository.ts'
import { updateAgentStatus } from '../testing/test-db.repository.ts'

useMockModel()

const DiscoverSchema = v.object({
  workspaces: v.array(v.object({ workspaceId: v.string(), goals: v.string() })),
})
const OverviewSchema = v.object({
  available: v.boolean(),
  goals: v.string(),
  members: v.array(v.object({ agentId: v.string() })),
})
const StatusSchema = v.object({ available: v.boolean(), status: v.string() })

describe('workspace discovery tools', () => {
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
    expect(await isMainAgent(management, main, Date.now())).toBe(true)
    const created = await exports.default.createWorkspace({
      requestId: uuidv7(),
      name: '研究メンバー',
      instructions: '論文比較',
      memberIds: [other],
    })
    workspaceId = created.workspaceId
  })

  it('executes discover_workspaces through the real model tool loop for main operator DM', async () => {
    const output = await invokeTool(main, 'discover_workspaces', { query: '研究' })
    const parsed = v.parse(DiscoverSchema, JSON.parse(output))
    expect(parsed.workspaces.map((item) => item.workspaceId)).toEqual([workspaceId])
    expect(parsed.workspaces[0]?.goals).toBe('論文比較')
  })

  it('executes overview and status tools for main operator DM', async () => {
    const overview = v.parse(
      OverviewSchema,
      JSON.parse(await invokeTool(main, 'workspace_overview', { workspaceId })),
    )
    expect(overview.available).toBe(true)
    expect(overview.goals).toBe('論文比較')
    expect(overview.members.map((member) => member.agentId)).toEqual([other])
    const status = v.parse(
      StatusSchema,
      JSON.parse(await invokeTool(main, 'workspace_status', { workspaceId })),
    )
    expect(status.available).toBe(true)
    expect(status.status).toBe('active')
  })

  it('rejects non-main agents and spoofed args', async () => {
    const spoofed = await invokeTool(other, 'discover_workspaces', {
      query: '研究',
      agentId: main,
    })
    expect(spoofed).toContain('unknown field')
    const output = await invokeTool(other, 'discover_workspaces', { query: '研究' })
    expect(output).toContain('workspace_discovery_forbidden')
  })

  it('rejects paused or reassigned main agents', async () => {
    await updateAgentStatus(management, { agentId: main, status: 'paused' })
    await expect(invokeTool(main, 'workspace_status', { workspaceId })).rejects.toThrow(
      'agent_unavailable',
    )
    await updateAgentStatus(management, { agentId: main, status: 'active' })
    const state = await mainAgentState(management, Date.now())
    const reassigned = await setMainAgent(
      management,
      {
        agentId: other,
        ...(state.agentId === undefined ? {} : { expectedAgentId: state.agentId }),
        expectedGeneration: state.generation,
      },
      Date.now(),
    )
    expect(reassigned.status).toBe('applied')
    const former = await invokeTool(main, 'workspace_status', { workspaceId })
    expect(former).toContain('workspace_discovery_forbidden')
    const restored = await setMainAgent(
      management,
      {
        agentId: main,
        expectedAgentId: other,
        expectedGeneration: reassigned.generation,
      },
      Date.now(),
    )
    expect(restored.status).toBe('applied')
  })

  it('rejects peer messages even for the main agent', async () => {
    const requestId = uuidv7()
    const stub = (await import('cloudflare:workers')).env.AGENTS.getByName(main)
    const { requestBody, toolCallResponse, toolOutputs } = await import('../testing/model.ts')
    const { waitForAnswer } = await import('../testing/rpc.ts')
    const { vi } = await import('vite-plus/test')
    vi.mocked(fetch).mockImplementationOnce(async () =>
      toolCallResponse({ name: 'discover_workspaces', arguments: { query: '研究' } }),
    )
    await stub.sendMessage(
      { requestId, content: 'Call discover' },
      { senderAgentId: other, hop: 1 },
    )
    await waitForAnswer(main, requestId)
    const result = toolOutputs(requestBody(vi.mocked(fetch).mock.calls.at(-1)?.[1])).at(-1)
    expect(result).toContain('peer_tool_restricted')
  })
})
