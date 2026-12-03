/**
 * Pause, resume, archive, and restore: the registry and the object's copy move together, a pause
 * stops a running turn before its next external call, and the state survives eviction.
 *
 * @module
 */
import { evictDurableObject, runInDurableObject } from 'cloudflare:test'
import { env, exports } from 'cloudflare:workers'
import { afterEach, describe, expect, it, vi } from 'vite-plus/test'
import { STATUS_KEY } from '../../agent/runtime/restrictions.ts'
import { MEMORY_AGENT_ID } from '../../memory/jobs.ts'
import type { AgentStatus } from '../../protocol.ts'
import {
  agentService,
  management,
  newAgentId,
  seedOnce,
  updateSettings,
} from '../../testing/management.ts'
import { textResponse, toolCallResponse } from '../../testing/model.ts'
import { modelResponse, rpcRejection, waitForAnswer } from '../../testing/rpc.ts'
import { listAuditByTarget, updateAgentStatus } from '../../testing/test-db.repository.ts'
import { currentTimeTool } from '../../tools/current-time.ts'
import { managementDb } from '../db.ts'
import { createAgentModels } from '../models.ts'
import { findAgentById, listAgentsForReconcile } from '../registry.repository.ts'
import { reconcileAgents } from './reconcile.service.ts'
// Load the provider outside short-lived DO requests.
import '@earendil-works/pi-ai/api/openai-responses'

afterEach(() => vi.restoreAllMocks())

async function registryStatus(agentId: string) {
  return (await findAgentById(management, agentId))?.status
}

async function objectStatus(agentId: string) {
  return runInDurableObject(env.AGENTS.getByName(agentId), (_, state) =>
    state.storage.kv.get<AgentStatus>(STATUS_KEY),
  )
}

async function actions(agentId: string) {
  return (await listAuditByTarget(management, { targetId: agentId })).map((row) => row.action)
}

function reconcile() {
  return reconcileAgents({
    env,
    db: managementDb(env.MANAGEMENT_DB),
    models: createAgentModels(),
    source: 'system',
    now: Date.now(),
  })
}

async function settled(agentId: string, requestId: string) {
  await expect
    .poll(
      async () => {
        using result = await exports.default.submission(agentId, requestId)
        return result?.submission.status
      },
      { timeout: 10_000 },
    )
    .toMatch(/^(done|unanswered)$/)
  using result = await exports.default.submission(agentId, requestId)
  return result?.submission
}

describe('pause and resume', () => {
  it('holds a pause in the registry and the object, across eviction, until resumed', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => modelResponse())
    const agentId = await newAgentId()
    await agentService().sendMessage(agentId, { requestId: 'before', content: 'Hello' })
    await waitForAnswer(agentId, 'before')

    const paused = await agentService().pauseAgent(agentId)
    expect(paused.status).toBe('paused')
    expect(await registryStatus(agentId)).toBe('paused')
    expect(await objectStatus(agentId)).toBe('paused')
    expect(await actions(agentId)).toEqual(
      expect.arrayContaining(['agent.pause', 'agent.pause.complete']),
    )

    // New input is refused; history stays readable.
    expect(
      await rpcRejection(agentService().sendMessage(agentId, { requestId: 'x', content: 'Hi' })),
    ).toMatch(/agent_unavailable/)
    using snapshot = await agentService().snapshot(agentId)
    expect(snapshot.agentId).toBe(agentId)

    // A repeated pause is harmless, and the pause outlives the object's instance.
    expect((await agentService().pauseAgent(agentId)).status).toBe('paused')
    await evictDurableObject(env.AGENTS.getByName(agentId))
    expect(await objectStatus(agentId)).toBe('paused')

    expect((await agentService().resumeAgent(agentId)).status).toBe('active')
    expect(await objectStatus(agentId)).toBe('active')
    await agentService().sendMessage(agentId, { requestId: 'after', content: 'Hello again' })
    await waitForAnswer(agentId, 'after')
  })

  it('stops a running turn before its next model request or tool call', async () => {
    const agentId = await newAgentId()
    await updateSettings(agentId, { tools: ['current_time'] })
    const execute = vi.spyOn(currentTimeTool, 'execute')
    const started = Promise.withResolvers<void>()
    const response = Promise.withResolvers<Response>()
    let requests = 0
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (_input, init) => {
      requests++
      if (requests > 1) return textResponse('Should not be reached')
      started.resolve()
      init?.signal?.addEventListener('abort', () =>
        response.resolve(toolCallResponse({ name: 'current_time', arguments: {} })),
      )
      return response.promise
    })
    await agentService().sendMessage(agentId, { requestId: 'running', content: 'Time?' })
    await started.promise
    const paused = agentService().pauseAgent(agentId)
    const submission = await settled(agentId, 'running')
    expect((await paused).status).toBe('paused')
    expect(submission?.status).toBe('unanswered')
    expect(requests).toBe(1)
    expect(execute).not.toHaveBeenCalled()
  })

  it('finishes a pause left in pausing at reconciliation', async () => {
    const agentId = await newAgentId()
    await updateAgentStatus(management, { status: 'pausing', agentId })
    await reconcile()
    expect(await registryStatus(agentId)).toBe('paused')
    expect(await objectStatus(agentId)).toBe('paused')
  })
})

describe('archive and restore', () => {
  it('keeps an archived agent readable and closed to input until it is restored', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => modelResponse())
    const agentId = await newAgentId()
    expect((await agentService().archiveAgent(agentId)).status).toBe('archived')
    expect(await objectStatus(agentId)).toBe('archived')
    expect(
      await rpcRejection(agentService().sendMessage(agentId, { requestId: 'x', content: 'Hi' })),
    ).toMatch(/agent_unavailable/)
    expect(await agentService().notifications(agentId)).toMatchObject({ notifications: [] })
    expect((await agentService().getConfig(agentId)).version).toBe(1)

    expect((await agentService().restoreAgent(agentId)).status).toBe('active')
    expect(await objectStatus(agentId)).toBe('active')
    await agentService().sendMessage(agentId, { requestId: 'back', content: 'Hello' })
    await waitForAnswer(agentId, 'back')
    expect(await actions(agentId)).toEqual(
      expect.arrayContaining(['agent.archive', 'agent.restore']),
    )
  })

  it('archives a paused agent', async () => {
    const agentId = await newAgentId()
    await agentService().pauseAgent(agentId)
    expect((await agentService().archiveAgent(agentId)).status).toBe('archived')
  })
})

describe('late and lost object syncs', () => {
  it('leaves work admitted after a restore running when the archive stop arrives late', async () => {
    const agentId = await newAgentId()
    await agentService().archiveAgent(agentId)
    await agentService().restoreAgent(agentId)
    const started = Promise.withResolvers<void>()
    const response = Promise.withResolvers<Response>()
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => {
      started.resolve()
      return response.promise
    })
    await agentService().sendMessage(agentId, { requestId: 'restored', content: 'Hello' })
    await started.promise

    const stub = env.AGENTS.getByName(agentId)
    expect(await stub.stop()).toMatchObject({ status: 'active' })
    expect(await stub.syncStatus()).toMatchObject({ status: 'active' })
    response.resolve(modelResponse())
    expect((await settled(agentId, 'restored'))?.status).toBe('done')
    expect(await objectStatus(agentId)).toBe('active')
  })

  it('syncs an object at reconciliation when a move left it behind', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => modelResponse())
    const agentId = await newAgentId()
    await agentService().archiveAgent(agentId)
    // The restore's registry write landed and its object sync was lost.
    await updateAgentStatus(management, { status: 'active', agentId })
    expect(await objectStatus(agentId)).toBe('archived')

    for (let run = 0; run < 3 && (await objectStatus(agentId)) !== 'active'; run++)
      await reconcile()
    expect(await objectStatus(agentId)).toBe('active')
    await agentService().sendMessage(agentId, { requestId: 'synced', content: 'Hello' })
    await waitForAnswer(agentId, 'synced')
    const pending = await listAgentsForReconcile(management, '', 1000)
    expect(pending.map((row) => row.agentId)).not.toContain(agentId)
  })

  it('audits racing moves from one state once', async () => {
    const agentId = await newAgentId()
    await Promise.all([agentService().pauseAgent(agentId), agentService().pauseAgent(agentId)])
    expect((await actions(agentId)).filter((action) => action === 'agent.pause')).toHaveLength(1)
  })
})

describe('refused moves', () => {
  it('names the state that refuses the move and changes nothing', async () => {
    const agentId = await newAgentId()
    // Asking for the state the agent is already in is a harmless repeat.
    expect((await agentService().resumeAgent(agentId)).status).toBe('active')
    expect((await agentService().restoreAgent(agentId)).status).toBe('active')
    await agentService().archiveAgent(agentId)
    expect(await rpcRejection(agentService().pauseAgent(agentId))).toMatch(
      /lifecycle_conflict: cannot pause .* while it is archived/,
    )
    expect(await rpcRejection(agentService().resumeAgent(agentId))).toMatch(
      /lifecycle_conflict: cannot resume .* while it is archived/,
    )
    expect(await registryStatus(agentId)).toBe('archived')
  })

  it('has no moves for dedicated agents', async () => {
    await seedOnce()
    expect(await rpcRejection(agentService().pauseAgent(MEMORY_AGENT_ID))).toMatch(/Unknown agent/)
    expect(await registryStatus(MEMORY_AGENT_ID)).toBe('active')
  })

  it('keeps the last working agent, so one remains to create others', async () => {
    const agentId = await newAgentId()
    const others = (await agentService().listAgents()).filter(
      (agent) =>
        agent.kind === 'working' &&
        agent.agentId !== agentId &&
        agent.status !== 'deleting' &&
        agent.status !== 'deleted',
    )
    for (const other of others)
      await updateAgentStatus(management, { agentId: other.agentId, status: 'deleted' })
    try {
      expect(await rpcRejection(agentService().deleteAgent(agentId))).toMatch(
        /lifecycle_conflict: cannot delete .*: it is the last working agent/,
      )
      expect(await registryStatus(agentId)).toBe('active')
    } finally {
      for (const other of others)
        await updateAgentStatus(management, { agentId: other.agentId, status: other.status })
    }
    expect((await agentService().deleteAgent(agentId)).status).toBe('deleting')
  })
})
