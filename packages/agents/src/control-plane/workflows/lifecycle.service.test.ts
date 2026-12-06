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
import { auditByOpId } from '../audit.service.ts'
import { managementDb } from '../db.ts'
import { createAgentModels } from '../models.ts'
import {
  findAgentById,
  listAgentsForReconcile,
  updateStatusStatement,
} from '../registry.repository.ts'
import { renameAgent } from './agents.service.ts'
import {
  archiveAgent,
  deleteAgent,
  pauseAgent,
  PURGE_GRACE_MS,
  syncObject,
} from './lifecycle.service.ts'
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

function call(db: D1Database = managementDb(env.MANAGEMENT_DB)) {
  return { env, db, models: createAgentModels(), source: 'operator' as const, now: Date.now() }
}

function reconcile() {
  return reconcileAgents({ ...call(), source: 'system' })
}

/** `db`, with its first write matching `held` waiting for `gate`; `reached` settles when it does. */
function holding(held: (sql: string) => boolean, gate: Promise<unknown>) {
  const reached = Promise.withResolvers<void>()
  let waiting = true
  const wait = async () => {
    if (!waiting) return
    waiting = false
    reached.resolve()
    await gate
  }
  const db = managementDb(env.MANAGEMENT_DB)
  const statement = (prepared: D1PreparedStatement): D1PreparedStatement =>
    new Proxy(prepared, {
      get(target, key) {
        if (key === 'bind') return (...values: unknown[]) => statement(target.bind(...values))
        const value: unknown = Reflect.get(target, key)
        if (typeof value !== 'function') return value
        if (key === 'run' || key === 'first' || key === 'all')
          return async (...args: unknown[]) => {
            await wait()
            return Reflect.apply(value, target, args)
          }
        return value.bind(target)
      },
    })
  const proxy = new Proxy(db, {
    get(target, key) {
      if (key === 'prepare')
        return (sql: string) => (held(sql) ? statement(target.prepare(sql)) : target.prepare(sql))
      if (key === 'batch')
        return async (statements: D1PreparedStatement[]) => {
          if (statements.length > 0 && held('batch')) await wait()
          return target.batch(statements)
        }
      const value: unknown = Reflect.get(target, key)
      return typeof value === 'function' ? value.bind(target) : value
    },
  })
  return { db: proxy, reached: reached.promise }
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

  it('decides a move again when the agent left the state it read and came back', async () => {
    const agentId = await newAgentId()
    const gate = Promise.withResolvers<void>()
    const late = holding((sql) => sql === 'batch', gate.promise)
    const pause = pauseAgent(call(late.db), agentId)
    await late.reached
    await agentService().pauseAgent(agentId)
    await agentService().resumeAgent(agentId)
    const resumedAt = (await findAgentById(management, agentId))?.updatedAt ?? 0
    gate.resolve()

    expect((await pause).status).toBe('paused')
    expect((await findAgentById(management, agentId))?.updatedAt).toBeGreaterThan(resumedAt)
    expect(await objectStatus(agentId)).toBe('paused')
    const moves = (await actions(agentId)).filter((action) => action !== 'agent.create')
    expect(moves.filter((action) => action === 'agent.pause')).toHaveLength(2)
    expect(moves.filter((action) => action === 'agent.pause.complete')).toHaveLength(2)
  })

  it('decides a move again when a late rename wrote an older time than the row had', async () => {
    const agentId = await newAgentId()
    const before = await findAgentById(management, agentId)
    if (!before) throw new Error('Missing agent')
    const gate = Promise.withResolvers<void>()
    const late = holding((sql) => sql === 'batch', gate.promise)
    const pause = pauseAgent(call(late.db), agentId)
    await late.reached
    await agentService().pauseAgent(agentId)
    await agentService().resumeAgent(agentId)
    const resumedAt = (await findAgentById(management, agentId))?.updatedAt ?? 0
    // A rename that read its clock before the pause commits after the resume.
    await renameAgent({ ...call(), now: before.updatedAt }, agentId, { displayName: 'Renamed' })
    expect((await findAgentById(management, agentId))?.updatedAt).toBeGreaterThan(resumedAt)
    gate.resolve()

    expect((await pause).status).toBe('paused')
    const moves = (await actions(agentId)).filter((action) => action === 'agent.pause')
    expect(moves).toHaveLength(2)
  })

  it('treats a pause another request completed after this one read the agent as done', async () => {
    const agentId = await newAgentId()
    const gate = Promise.withResolvers<void>()
    let reads = 0
    // Hold the second registry read: the first already saw the agent active.
    const late = holding((sql) => sql.includes('FROM agents') && ++reads === 2, gate.promise)
    const repeat = pauseAgent(call(late.db), agentId)
    await late.reached
    await agentService().pauseAgent(agentId)
    expect(await registryStatus(agentId)).toBe('paused')
    gate.resolve()

    expect((await repeat).status).toBe('paused')
  })

  it('starts the grace period of a delete from the row it moves, not the one it first read', async () => {
    const agentId = await newAgentId()
    const before = await findAgentById(management, agentId)
    if (!before) throw new Error('Missing agent')
    const gate = Promise.withResolvers<void>()
    const late = holding((sql) => sql === 'batch', gate.promise)
    const deleting = deleteAgent({ ...call(late.db), now: before.updatedAt }, agentId)
    await late.reached
    await agentService().archiveAgent(agentId)
    await agentService().restoreAgent(agentId)
    const restored = await findAgentById(management, agentId)
    if (!restored) throw new Error('Missing agent')
    gate.resolve()

    expect((await deleting).status).toBe('deleting')
    const row = await findAgentById(management, agentId)
    expect(row?.updatedAt).toBeGreaterThan(restored.updatedAt)
    expect(row?.purgeAfter).toBe((row?.updatedAt ?? 0) + PURGE_GRACE_MS)
    const deletes = (await actions(agentId)).filter((action) => action === 'agent.delete')
    expect(deletes).toHaveLength(1)
  })

  it('stops a newer pause again before completing it from an older stop', async () => {
    const agentId = await newAgentId()
    const events: string[] = []
    /** `env`, whose agent stubs record each stop, or hold it until `gate` settles. */
    const stubs = (record: boolean, gate?: Promise<unknown>) =>
      new Proxy(env, {
        get(target, key) {
          if (key !== 'AGENTS') return Reflect.get(target, key)
          return new Proxy(target.AGENTS, {
            get(agents, name) {
              if (name !== 'getByName') return Reflect.get(agents, name)
              return (id: string) => {
                const stub = agents.getByName(id)
                return new Proxy(stub, {
                  get(object, method) {
                    if (method !== 'stop') return Reflect.get(object, method)
                    return async () => {
                      if (record) events.push('stop')
                      await gate
                      return object.stop()
                    }
                  },
                })
              }
            },
          })
        },
      })
    const gate = Promise.withResolvers<void>()
    let batches = 0
    const completion = holding((sql) => sql === 'batch' && ++batches === 2, gate.promise)
    const recorded = new Proxy(completion.db, {
      get(target, key) {
        if (key === 'batch')
          return async (statements: D1PreparedStatement[]) => {
            const result = await target.batch(statements)
            if (batches >= 2) events.push('batch')
            return result
          }
        const value: unknown = Reflect.get(target, key)
        return typeof value === 'function' ? value.bind(target) : value
      },
    })
    const first = pauseAgent({ ...call(recorded), env: stubs(true) }, agentId)
    await completion.reached
    await agentService().resumeAgent(agentId)
    const stalled = Promise.withResolvers<void>()
    const second = pauseAgent({ ...call(), env: stubs(false, stalled.promise) }, agentId)
    await expect.poll(() => registryStatus(agentId)).toBe('pausing')
    events.length = 0
    gate.resolve()

    expect((await first).status).toBe('paused')
    // The completion held from the first stop lost; the newer pause was stopped before it landed.
    expect(events).toEqual(['batch', 'stop', 'batch', 'stop'])
    stalled.resolve()
    expect((await second).status).toBe('paused')
  })

  it('audits only the move that landed when a losing move used the same time', async () => {
    const agentId = await newAgentId()
    const before = await findAgentById(management, agentId)
    if (!before) throw new Error('Missing agent')
    const now = Date.now() + 60_000
    const gate = Promise.withResolvers<void>()
    const late = holding((sql) => sql === 'batch', gate.promise)
    const losing = archiveAgent({ ...call(late.db), now }, agentId)
    await late.reached
    await renameAgent({ ...call(), now: before.updatedAt }, agentId, { displayName: 'Renamed' })
    await archiveAgent({ ...call(), now }, agentId)
    expect((await findAgentById(management, agentId))?.updatedAt).toBe(now)
    gate.resolve()

    expect((await losing).status).toBe('archived')
    const moves = (await actions(agentId)).filter((action) => action === 'agent.archive')
    expect(moves).toHaveLength(1)
  })

  it('stops running work when a late sync delivers an archive whose stop was lost', async () => {
    const agentId = await newAgentId()
    const started = Promise.withResolvers<void>()
    const response = Promise.withResolvers<Response>()
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (_input, init) => {
      started.resolve()
      init?.signal?.addEventListener('abort', () => response.resolve(textResponse('Too late')))
      return response.promise
    })
    await agentService().sendMessage(agentId, { requestId: 'running', content: 'Hello' })
    await started.promise
    // An archive's registry write landed and its stop never reached the object.
    await updateAgentStatus(management, { status: 'archived', agentId })

    // The sync of an earlier resume arrives now and reads the archive.
    await syncObject(call(), agentId)
    expect((await settled(agentId, 'running'))?.status).toBe('unanswered')
    expect(await objectStatus(agentId)).toBe('archived')
  })

  it('finds an object behind when its confirmation arrived after a later move', async () => {
    const agentId = await newAgentId()
    // Asking for the current state syncs the object, so it starts out confirmed.
    await agentService().resumeAgent(agentId)
    const confirmed = await listAgentsForReconcile(management, '', 1000)
    expect(confirmed.map((behind) => behind.agentId)).not.toContain(agentId)
    const gate = Promise.withResolvers<void>()
    const slow = holding((sql) => sql.includes('SET object_status'), gate.promise)
    const archive = archiveAgent(call(slow.db), agentId)
    await slow.reached
    expect(await objectStatus(agentId)).toBe('archived')
    // A restore's registry write lands before the archive's confirmation; its own sync is lost.
    const row = await findAgentById(management, agentId)
    if (!row) throw new Error('Missing agent')
    await updateStatusStatement(management, {
      agentId,
      expected: 'archived',
      expectedAt: row.updatedAt,
      status: 'active',
      updatedAt: row.updatedAt + 1,
    }).run()
    gate.resolve()
    await archive

    const pending = await listAgentsForReconcile(management, '', 1000)
    expect(pending.map((behind) => behind.agentId)).toContain(agentId)
    for (let run = 0; run < 3 && (await objectStatus(agentId)) !== 'active'; run++)
      await reconcile()
    expect(await objectStatus(agentId)).toBe('active')
  })

  it('stops running work at reconciliation when the stop of an archive was lost', async () => {
    const agentId = await newAgentId()
    const started = Promise.withResolvers<void>()
    const response = Promise.withResolvers<Response>()
    let requests = 0
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (_input, init) => {
      requests++
      started.resolve()
      init?.signal?.addEventListener('abort', () => response.resolve(textResponse('Too late')))
      return response.promise
    })
    await agentService().sendMessage(agentId, { requestId: 'running', content: 'Hello' })
    await started.promise
    // The archive's registry write landed and its stop never reached the object.
    await updateAgentStatus(management, { status: 'archived', agentId })

    for (let run = 0; run < 3 && (await objectStatus(agentId)) !== 'archived'; run++)
      await reconcile()
    expect((await settled(agentId, 'running'))?.status).toBe('unanswered')
    expect(await objectStatus(agentId)).toBe('archived')
    expect(requests).toBe(1)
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

  it('keeps the last working agent and audits only its later successful deletion', async () => {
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
      expect(await auditByOpId(management, `agent.delete:${agentId}`)).toBeUndefined()
    } finally {
      for (const other of others)
        await updateAgentStatus(management, { agentId: other.agentId, status: other.status })
    }
    const deleted = await agentService().deleteAgent(agentId)
    expect(deleted.status).toBe('deleting')
    const audit = await auditByOpId(management, `agent.delete:${agentId}`)
    expect(JSON.parse(audit?.detailJson ?? '{}')).toMatchObject({ purgeAfter: deleted.purgeAfter })
    expect((await actions(agentId)).filter((action) => action === 'agent.delete')).toHaveLength(1)
  })
})
