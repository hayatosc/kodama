import { env, exports } from 'cloudflare:workers'
import { runInDurableObject } from 'cloudflare:test'
import { beforeAll, describe, expect, it } from 'vite-plus/test'
import * as v from 'valibot'
import { uuidv7 } from '../lib/uuid.ts'
import { management, newAgentId } from '../testing/management.ts'
import {
  invokeTool,
  mockToolCall,
  toolOutputsFor,
  useMockModel,
  waitForAnswer,
} from '../testing/rpc.ts'
import { vi } from 'vite-plus/test'
import {
  isMainAgent,
  mainAgentState,
  setMainAgent,
} from '../control-plane/main-agent.repository.ts'
import { updateAgentStatus } from '../testing/test-db.repository.ts'
import { WorkspaceObject } from './workspace/object.ts'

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

  it('rejects main reassignment away and back during a tool call', async () => {
    const requestId = uuidv7()
    const marker = `Check status ${requestId}`
    mockToolCall(marker, { name: 'workspace_status', arguments: { workspaceId } })
    let startedResolve: () => void = () => {}
    const started = new Promise<void>((resolve) => {
      startedResolve = resolve
    })
    let gateResolve: () => void = () => {}
    const gate = new Promise<void>((resolve) => {
      gateResolve = resolve
    })
    const spy = vi
      .spyOn(WorkspaceObject.prototype, 'workspaceState')
      .mockImplementationOnce(async function (this: WorkspaceObject) {
        startedResolve()
        await gate
        spy.mockRestore()
        return this.workspaceState()
      })
    try {
      const send = exports.default.sendMessage(main, { requestId, content: marker })
      await started
      const state = await mainAgentState(management, Date.now())
      const away = await setMainAgent(
        management,
        {
          agentId: other,
          ...(state.agentId === undefined ? {} : { expectedAgentId: state.agentId }),
          expectedGeneration: state.generation,
        },
        Date.now(),
      )
      expect(away.status).toBe('applied')
      const back = await setMainAgent(
        management,
        {
          agentId: main,
          expectedAgentId: other,
          expectedGeneration: away.generation,
        },
        Date.now(),
      )
      expect(back.status).toBe('applied')
      gateResolve()
      await send
      await waitForAnswer(main, requestId)
      const result = toolOutputsFor(marker).at(-1)
      expect(result).toContain('workspace_discovery_forbidden')
    } finally {
      gateResolve()
      spy.mockRestore()
      const state = await mainAgentState(management, Date.now())
      if (state.agentId !== main) {
        await setMainAgent(
          management,
          {
            agentId: main,
            ...(state.agentId === undefined ? {} : { expectedAgentId: state.agentId }),
            expectedGeneration: state.generation,
          },
          Date.now(),
        )
      }
    }
  })

  it('rejects the main agent when stopped during a tool call', async () => {
    const requestId = uuidv7()
    const marker = `Pause status ${requestId}`
    mockToolCall(marker, { name: 'workspace_status', arguments: { workspaceId } })
    let startedResolve: () => void = () => {}
    const started = new Promise<void>((resolve) => {
      startedResolve = resolve
    })
    let gateResolve: () => void = () => {}
    const gate = new Promise<void>((resolve) => {
      gateResolve = resolve
    })
    const spy = vi
      .spyOn(WorkspaceObject.prototype, 'workspaceState')
      .mockImplementationOnce(async function (this: WorkspaceObject) {
        startedResolve()
        await gate
        spy.mockRestore()
        return this.workspaceState()
      })
    try {
      const send = exports.default.sendMessage(main, { requestId, content: marker })
      await started
      await updateAgentStatus(management, { agentId: main, status: 'paused' })
      gateResolve()
      await send
      await new Promise((resolve) => setTimeout(resolve, 100))
      await updateAgentStatus(management, { agentId: main, status: 'active' })
      const found = await runInDurableObject(env.AGENTS.getByName(main), async (_agent, state) => {
        const tables = state.storage.sql
          .exec<{ name: string }>("SELECT name FROM sqlite_master WHERE type = 'table'")
          .toArray()
        for (const table of tables) {
          if (!/^[A-Za-z0-9_]+$/.test(table.name)) continue
          const rows = state.storage.sql.exec(`SELECT * FROM "${table.name}"`).toArray()
          if (JSON.stringify(rows).includes('workspace_discovery_forbidden')) return true
        }
        return false
      })
      expect(found).toBe(true)
    } finally {
      gateResolve()
      spy.mockRestore()
      await updateAgentStatus(management, { agentId: main, status: 'active' })
    }
  })

  it('rejects peer messages even for the main agent', async () => {
    const requestId = uuidv7()
    const marker = `Peer discover ${requestId}`
    const stub = env.AGENTS.getByName(main)
    mockToolCall(marker, { name: 'discover_workspaces', arguments: { query: '研究' } })
    await stub.sendMessage({ requestId, content: marker }, { senderAgentId: other, hop: 1 })
    await waitForAnswer(main, requestId)
    const result = toolOutputsFor(marker).at(-1)
    expect(result).toContain('peer_tool_restricted')
  })
})
