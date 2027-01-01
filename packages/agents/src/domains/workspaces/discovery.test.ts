import { runInDurableObject } from 'cloudflare:test'
import { env, exports } from 'cloudflare:workers'
import { beforeAll, beforeEach, describe, expect, it } from 'vite-plus/test'
import * as v from 'valibot'
import { uuidv7 } from '../../shared/uuid.ts'
import {
  desiredSettings,
  management,
  newAgentId,
  updateSettings,
} from '../../testing/management.ts'
import { wakeInbox } from '../../testing/inbox.ts'
import { textResponse, toolCallResponse } from '../../testing/model.ts'
import {
  invokeTool,
  mockToolCall,
  toolOutputsFor,
  useMockModel,
  waitForAnswer,
} from '../../testing/rpc.ts'
import { vi } from 'vite-plus/test'
import { isMainAgent, mainAgentState, setMainAgent } from '../registry/main-agent.ts'
import { updateAgentStatus } from '../../testing/test-db.ts'
import { setAlarm } from '../agent/runtime/alarms.ts'
import { WorkspaceObject } from './object.ts'
import * as discoveryTools from '../capabilities/workspace-discovery.ts'

type ToolOutcome = { ok: true; output: string } | { ok: false; error: unknown }
let observeTool:
  | ((call: discoveryTools.WorkspaceDiscoveryCall, outcome: Promise<ToolOutcome>) => void)
  | undefined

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

  beforeEach(() => {
    const original = discoveryTools.createWorkspaceDiscoveryTools
    vi.spyOn(discoveryTools, 'createWorkspaceDiscoveryTools').mockImplementation((handler) => {
      if (handler === undefined) return original(handler)
      return original(async (call, api, context) => {
        const outcome: Promise<ToolOutcome> = (async () => {
          try {
            return { ok: true as const, output: await handler(call, api, context) }
          } catch (error) {
            return { ok: false as const, error }
          }
        })()
        observeTool?.(call, outcome)
        const settled = await outcome
        if (!settled.ok) throw settled.error
        return settled.output
      })
    })
  })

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

  it.each(['workspace_overview', 'workspace_status'] as const)(
    'marks %s stale when only the work list fails to load',
    async (tool) => {
      vi.spyOn(WorkspaceObject.prototype, 'workspaceWorks').mockRejectedValueOnce(
        new Error('offline'),
      )
      const result: unknown = JSON.parse(await invokeTool(main, tool, { workspaceId }))
      expect(result).toMatchObject({ available: true, freshness: 'stale', works: [] })
    },
  )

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
      .spyOn(WorkspaceObject.prototype, 'workspaceDiscoveryState')
      .mockImplementationOnce(async function (this: WorkspaceObject) {
        startedResolve()
        await gate
        spy.mockRestore()
        return this.workspaceDiscoveryState()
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
      .spyOn(WorkspaceObject.prototype, 'workspaceDiscoveryState')
      .mockImplementationOnce(async function (this: WorkspaceObject) {
        startedResolve()
        await gate
        spy.mockRestore()
        return this.workspaceDiscoveryState()
      })
    try {
      let outcomeResolve: (outcome: ToolOutcome) => void = () => {}
      const outcome = new Promise<ToolOutcome>((resolve) => {
        outcomeResolve = resolve
      })
      observeTool = (call, pending) => {
        if (call.tool !== 'workspace_status' || call.input.workspaceId !== workspaceId) return
        observeTool = undefined
        void pending.then(outcomeResolve)
      }
      const send = exports.default.sendMessage(main, { requestId, content: marker })
      await started
      await updateAgentStatus(management, { agentId: main, status: 'paused' })
      gateResolve()
      await send
      const result = await Promise.race([
        outcome,
        new Promise<never>((_, reject) =>
          setTimeout(() => reject(new Error('tool call did not settle')), 5000),
        ),
      ])
      expect(result.ok).toBe(false)
      if (result.ok) throw new Error('expected forbidden tool error')
      expect(String(result.error)).toContain('workspace_discovery_forbidden')
    } finally {
      observeTool = undefined
      gateResolve()
      spy.mockRestore()
      await updateAgentStatus(management, { agentId: main, status: 'active' })
    }
  })

  it('allows an automatic directory read after a steered approval in the same DM run', async () => {
    const settings = await desiredSettings(main)
    await updateSettings(main, { toolPolicy: { workspace_status: 'ask' } })
    const status = { name: 'workspace_status', arguments: { workspaceId } }
    const clock = { name: 'current_time', arguments: {} }
    const started = Promise.withResolvers<void>()
    const release = Promise.withResolvers<void>()
    const outcomes: [string, boolean][] = []
    observeTool = (call, result) => {
      void result.then((outcome) => outcomes.push([call.tool, outcome.ok]))
    }
    vi.mocked(fetch)
      .mockImplementationOnce(async () => toolCallResponse(status, clock))
      .mockImplementationOnce(async () => {
        started.resolve()
        await release.promise
        return toolCallResponse(clock)
      })
      .mockImplementationOnce(async () => toolCallResponse(status))
      .mockImplementationOnce(async () =>
        toolCallResponse({ name: 'discover_workspaces', arguments: {} }),
      )
      .mockImplementationOnce(async () => textResponse('Done'))
    try {
      const requestId = uuidv7()
      await exports.default.sendMessage(main, {
        requestId,
        content: 'Check the status and find rooms',
      })
      await started.promise
      const pending = (await exports.default.deferredCalls(main)).find(
        (row) => row.state === 'pending',
      )
      if (!pending) throw new Error('Expected pending status read')
      await exports.default.resolveDeferredCall(main, {
        approvalId: pending.approvalId,
        decision: 'approve',
      })
      await wakeInbox(main)
      release.resolve()
      await waitForAnswer(main, requestId)
      expect(outcomes).toEqual([
        ['workspace_status', true],
        ['discover_workspaces', true],
      ])
    } finally {
      release.resolve()
      observeTool = undefined
      await updateSettings(main, { toolPolicy: settings.toolPolicy ?? {} })
    }
  })

  it('runs after the operator approves a call that requires confirmation', async () => {
    const settings = await desiredSettings(main)
    await updateSettings(main, { toolPolicy: { workspace_status: 'ask' } })
    const call = { name: 'workspace_status', arguments: { workspaceId } }
    try {
      const requestId = uuidv7()
      const marker = `Approve status ${requestId}`
      mockToolCall(marker, call)
      await exports.default.sendMessage(main, { requestId, content: marker })
      await waitForAnswer(main, requestId)
      const [pending] = await exports.default.deferredCalls(main)
      if (!pending) throw new Error('Expected pending deferred call')
      const outcome = Promise.withResolvers<ToolOutcome>()
      observeTool = (_call, result) => {
        observeTool = undefined
        void result.then(outcome.resolve)
      }
      vi.mocked(fetch).mockImplementationOnce(async () => toolCallResponse(call))
      await exports.default.resolveDeferredCall(main, {
        approvalId: pending.approvalId,
        decision: 'approve',
      })
      await runInDurableObject(env.AGENTS.getByName(main), async (instance, state) => {
        await setAlarm(state.storage, 'inbox', Date.now() - 1)
        await instance.alarm()
      })
      const result = await outcome.promise
      if (!result.ok) throw result.error
      expect(v.parse(StatusSchema, JSON.parse(result.output)).available).toBe(true)
    } finally {
      observeTool = undefined
      await updateSettings(main, { toolPolicy: settings.toolPolicy ?? {} })
    }
  })

  it('keeps the operator request across successive approvals and automatic reads', async () => {
    const settings = await desiredSettings(main)
    await updateSettings(main, {
      toolPolicy: { workspace_status: 'ask', workspace_overview: 'ask' },
    })
    const status = { name: 'workspace_status', arguments: { workspaceId } }
    const overview = { name: 'workspace_overview', arguments: { workspaceId } }
    const discover = { name: 'discover_workspaces', arguments: {} }
    const approve = async (toolName: string, ...responses: (typeof status | typeof discover)[]) => {
      const pending = await vi.waitFor(async () => {
        const calls = await exports.default.deferredCalls(main)
        const call = calls.find((item) => item.toolName === toolName)
        if (!call) throw new Error('Expected pending deferred call')
        return call
      })
      for (const call of responses)
        vi.mocked(fetch).mockImplementationOnce(async () => toolCallResponse(call))
      await exports.default.resolveDeferredCall(main, {
        approvalId: pending.approvalId,
        decision: 'approve',
      })
      await runInDurableObject(env.AGENTS.getByName(main), async (instance, state) => {
        await setAlarm(state.storage, 'inbox', Date.now() - 1)
        await instance.alarm()
      })
    }
    const outcomes: [string, ToolOutcome][] = []
    observeTool = (call, result) => {
      void result.then((outcome) => outcomes.push([call.tool, outcome]))
    }
    try {
      const requestId = uuidv7()
      const marker = `Approve twice ${requestId}`
      mockToolCall(marker, status)
      await exports.default.sendMessage(main, { requestId, content: marker })
      await waitForAnswer(main, requestId)
      await approve('workspace_status', status, overview)
      await approve('workspace_overview', overview, discover)
      await vi.waitFor(() => expect(outcomes).toHaveLength(3))
      expect(outcomes.map(([tool, outcome]) => [tool, outcome.ok])).toEqual([
        ['workspace_status', true],
        ['workspace_overview', true],
        ['discover_workspaces', true],
      ])
    } finally {
      observeTool = undefined
      await updateSettings(main, { toolPolicy: settings.toolPolicy ?? {} })
    }
  })

  it.each(['workspace_overview', 'workspace_status'] as const)(
    'reads %s on a delegated request',
    async (name) => {
      const requestId = uuidv7()
      const marker = `Peer room ${requestId}`
      mockToolCall(marker, { name, arguments: { workspaceId } })
      await env.AGENTS.getByName(other).sendTo(main, { requestId, content: marker })
      await waitForAnswer(main, requestId)
      expect(JSON.parse(toolOutputsFor(marker).at(-1) ?? 'null')).toMatchObject(
        name === 'workspace_overview'
          ? { available: true, goals: '論文比較', members: [{ agentId: other }] }
          : { available: true, status: 'active' },
      )
    },
  )

  it.each(['discover_workspaces', 'workspace_overview', 'workspace_status'] as const)(
    'blocks scheduled-origin delegation for %s',
    async (name) => {
      const requestId = uuidv7()
      const marker = `Scheduled discovery ${requestId}`
      const settings = await desiredSettings(main)
      await updateSettings(main, { toolPolicy: { [name]: 'ask' } })
      try {
        mockToolCall(marker, {
          name,
          arguments: name === 'discover_workspaces' ? {} : { workspaceId },
        })
        await env.AGENTS.getByName(main).sendMessage(
          { requestId, content: marker },
          { senderAgentId: other, hop: 2, scheduledHop: 0 },
        )
        await waitForAnswer(main, requestId)
        expect(toolOutputsFor(marker).at(-1)).toContain('workspace_discovery_forbidden')
        expect(
          (await exports.default.pendingApprovals(main)).calls.some(
            (call) => call.toolName === name,
          ),
        ).toBe(false)
      } finally {
        await updateSettings(main, { toolPolicy: settings.toolPolicy })
      }
    },
  )

  it('restores the delegated inbox request after discovery approval', async () => {
    const settings = await desiredSettings(main)
    await updateSettings(main, { toolPolicy: { discover_workspaces: 'ask' } })
    const call = { name: 'discover_workspaces', arguments: { query: '研究' } }
    try {
      vi.mocked(fetch).mockImplementationOnce(async () => toolCallResponse(call))
      await env.AGENTS.getByName(main).ingestEvent({
        requestId: uuidv7(),
        source: 'peer',
        content: 'Find the research room.',
      })
      await wakeInbox(main)
      const pending = await vi.waitFor(async () => {
        const row = (await exports.default.pendingApprovals(main)).calls.find(
          (item) => item.toolName === call.name,
        )
        if (!row) throw new Error('Expected discovery approval')
        return row
      })
      const outcome = Promise.withResolvers<ToolOutcome>()
      observeTool = (_, result) => {
        void result.then(outcome.resolve)
      }
      vi.mocked(fetch).mockImplementationOnce(async () => toolCallResponse(call))
      await exports.default.resolveDeferredCall(main, {
        approvalId: pending.approvalId,
        decision: 'approve',
      })
      await wakeInbox(main)
      const result = await outcome.promise
      if (!result.ok) throw result.error
      expect(result.output).toContain(workspaceId)
    } finally {
      observeTool = undefined
      await updateSettings(main, { toolPolicy: settings.toolPolicy ?? {} })
    }
  })

  it('allows the main agent to handle delegated discovery', async () => {
    const requestId = uuidv7()
    const marker = `Peer discover ${requestId}`
    mockToolCall(marker, { name: 'discover_workspaces', arguments: { query: '研究' } })
    await env.AGENTS.getByName(other).sendTo(main, { requestId, content: marker })
    await waitForAnswer(main, requestId)
    const result = toolOutputsFor(marker).at(-1)
    expect(result).toContain(workspaceId)
  })
})
