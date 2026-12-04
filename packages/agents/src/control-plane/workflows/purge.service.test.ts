/**
 * Deleting refuses all execution at once; after the grace period the purge removes the agent's
 * data step by step, resumes after a failure, keeps shared data, and never recreates the object.
 *
 * @module
 */
import { evictDurableObject, runInDurableObject } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vite-plus/test'
import { Agent } from '../../agent/agent.ts'
import { STATUS_KEY } from '../../agent/runtime/restrictions.ts'
import { isConstraintError } from '../../lib/errors.ts'
import { runBatch } from '../../lib/reylo.ts'
import { uuidv7 } from '../../lib/uuid.ts'
import { agentScope } from '../../memory/store/db.ts'
import { purgeAgentMemoryBatch } from '../../memory/store/purge.repository.ts'
import { listActiveRecordContents } from '../../memory/store/records.repository.ts'
import { claimRevision } from '../../memory/store/statements.repository.ts'
import { testCredentialRefs } from '../../testing/credentials.ts'
import {
  agentService,
  holdStatus,
  management,
  newAgentId,
  seedOnce,
} from '../../testing/management.ts'
import { COMPACT_AFTER_TURN_7, compactedAgent, mockModel } from '../../testing/conversation.ts'
import { context, db, memoryAgent, write } from '../../testing/memory.ts'
import { modelResponse, rpcRejection, waitForAnswer } from '../../testing/rpc.ts'
import {
  countAgentSkills,
  countLedgerRows,
  countRevisionClaims,
  insertTestLedgerRows,
  insertTestRevisionClaims,
  insertTestSkills,
  listAllAgentCredentialRefs,
  listAllConfigVersions,
  listAllCredentialGrants,
  listAllRevisionClaims,
  listAuditByTarget,
  listUsageDailyByAgent,
  updateAgentPurgeState,
  updateAgentStatus,
  updateAgentVersions,
  getUsageIngestionByAgent,
  upsertTestIngestionCaughtUp,
} from '../../testing/test-db.repository.ts'
import { defaultAgentSettings } from '../config.ts'
import { managementDb } from '../db.ts'
import { createAgentModels } from '../models.ts'
import { auditByOpId, auditStatement } from '../audit.service.ts'
import {
  claimPurgeLease,
  listDuePurges,
  listUnstoppedDeletes,
  markPurgeAttempted,
} from '../purge.repository.ts'
import { agentWriteFence, findAgentById } from '../registry.repository.ts'
import { PURGE_GRACE_MS } from './lifecycle.service.ts'
import { finishProvisioning, pushDesired, renameAgent } from './agents.service.ts'
import { agentR2Prefixes, continuePurge, purgeAgent, purgeAgents } from './purge.service.ts'
import { aggregateUsage } from './usage.service.ts'
import { ingestUsage, usageCheckpoint } from '../usage.service.ts'
import { usageRecord } from '../../testing/usage.ts'
// Load the provider outside short-lived DO requests.
import '@earendil-works/pi-ai/api/openai-responses'

beforeAll(seedOnce)
afterEach(() => vi.restoreAllMocks())

const DAY = 24 * 60 * 60_000

function call(now: number) {
  return {
    env,
    db: managementDb(env.MANAGEMENT_DB),
    models: createAgentModels(),
    source: 'system' as const,
    now,
  }
}

/** A time after the grace period of an agent deleted now. */
const later = () => Date.now() + PURGE_GRACE_MS + DAY

/** Purge one agent as the cron would, once its grace period has passed. */
function purgeLater(agentId: string) {
  return purgeAgent(call(later()), agentId)
}

/**
 * The tables and keys left in the object's storage, read in its running instance. A new instance
 * would open its tables again, so the purged instance itself is where storage is seen empty.
 */
async function storedNames(agentId: string): Promise<string[]> {
  return runInDurableObject(env.AGENTS.getByName(agentId), (_, state) => [
    ...state.storage.sql
      .exec<{ name: string }>("SELECT name FROM sqlite_master WHERE type = 'table'")
      .toArray()
      .map((row) => row.name)
      .filter((name) => !name.startsWith('_cf_') && !name.startsWith('sqlite_')),
    ...[...state.storage.kv.list()].map(([key]) => key),
  ])
}

/** A working agent with a slug, version, grants, a conversation, memory, and R2 data. */
async function populatedAgent() {
  vi.spyOn(globalThis, 'fetch').mockImplementation(async () => modelResponse())
  const slug = `doomed-${uuidv7().slice(-12)}`
  const created = await agentService().createAgent({
    requestId: uuidv7(),
    displayName: 'Doomed',
    slug,
    settings: { ...defaultAgentSettings(env), credentials: await testCredentialRefs() },
  })
  const { agentId } = created
  await agentService().sendMessage(agentId, { requestId: 'hello', content: 'Hello' })
  await waitForAnswer(agentId, 'hello')
  await write({ scope: agentScope(agentId), kind: 'fact', content: 'Own', sourceAgentId: agentId })
  await write({
    scope: 'shared:team',
    kind: 'fact',
    content: `Shared from ${agentId}`,
    sourceAgentId: agentId,
  })
  for (const prefix of agentR2Prefixes(agentId)) await env.ARCHIVE.put(`${prefix}object`, 'x')
  return { agentId, slug }
}

async function r2Keys(agentId: string): Promise<string[]> {
  const keys: string[] = []
  for (const prefix of agentR2Prefixes(agentId))
    keys.push(...(await env.ARCHIVE.list({ prefix })).objects.map((object) => object.key))
  return keys
}

/**
 * Memory rows of another agent, seeded beside the purged one's; `counts` reads them, so a test can
 * show the purge left them alone.
 */
async function bystanderMemory() {
  const agentId = uuidv7()
  await insertTestSkills(db, { agentId, count: 3 })
  const record = await write({
    scope: agentScope(agentId),
    kind: 'fact',
    content: 'Bystander',
    sourceAgentId: agentId,
  })
  const task = `${agentId}/task-1`
  await insertTestLedgerRows(db, { target: 'record', targetId: record, count: 2 })
  await insertTestLedgerRows(db, { target: 'task', targetId: task, count: 2 })
  await insertTestRevisionClaims(db, { target: 'record', targetId: record, count: 2 })
  await insertTestRevisionClaims(db, { target: 'task', targetId: task, count: 2 })
  await runBatch(db, [claimRevision(db, context(), 'checkpoint', agentId, 1)])
  const counts = async () => ({
    skills: await countAgentSkills(db, agentId),
    records: await listActiveRecordContents(db, agentScope(agentId)),
    ledger: (await countLedgerRows(db, record)) + (await countLedgerRows(db, task)),
    claims:
      (await countRevisionClaims(db, record)) +
      (await countRevisionClaims(db, task)) +
      (await countRevisionClaims(db, agentId)),
  })
  return { counts, before: await counts() }
}

describe('delete', () => {
  it('refuses execution and management at once, and is idempotent', async () => {
    const agentId = await newAgentId()
    const { settings } = await agentService().getConfig(agentId)
    const deleted = await agentService().deleteAgent(agentId)
    expect(deleted.status).toBe('deleting')
    expect(deleted.purgeAfter).toBeGreaterThan(Date.now() + PURGE_GRACE_MS - DAY)
    expect(
      await runInDurableObject(env.AGENTS.getByName(agentId), (_, state) =>
        state.storage.kv.get(STATUS_KEY),
      ),
    ).toBe('deleting')

    const refused = [
      () => agentService().sendMessage(agentId, { requestId: 'x', content: 'Hi' }),
      () => agentService().snapshot(agentId),
      () => agentService().getConfig(agentId),
      () => agentService().configHistory(agentId),
      () => agentService().renameAgent(agentId, { displayName: 'Renamed' }),
      () =>
        agentService().updateConfig(agentId, { requestId: uuidv7(), expectedVersion: 1, settings }),
    ]
    for (const attempt of refused)
      expect(await rpcRejection(attempt())).toMatch(/agent_unavailable/)
    const [credentialId = ''] = Object.values((await testCredentialRefs()).primary)
    expect(await rpcRejection(agentService().assignCredential(credentialId, agentId))).toMatch(
      /credential_unavailable: agent .* is deleting/,
    )
    expect(await rpcRejection(agentService().grantCredential(credentialId, agentId))).toMatch(
      /credential_unavailable: agent .* is deleting/,
    )
    expect(await rpcRejection(agentService().resumeAgent(agentId))).toMatch(/lifecycle_conflict/)
    expect((await agentService().deleteAgent(agentId)).status).toBe('deleting')

    // Nothing is purged before the grace period has passed.
    await purgeAgent(call(Date.now()), agentId)
    expect((await findAgentById(management, agentId))?.purgeState).toBe('management')
  })

  it('refuses a stop that arrives after the purge removed the object storage', async () => {
    const { agentId } = await populatedAgent()
    await agentService().deleteAgent(agentId)
    const later = Date.now() + PURGE_GRACE_MS + 60_000
    while ((await purgeAgent(call(later), agentId)).status !== 'deleted');

    expect(await rpcRejection(env.AGENTS.getByName(agentId).stop())).toMatch(
      /agent_unavailable: .* is purged/,
    )
    expect(await storedNames(agentId)).toEqual([])
  })

  it('erases what a late call created when it wakes the object of a purged agent', async () => {
    const agentId = await newAgentId()
    await holdStatus(agentId, 'active')
    const stub = env.AGENTS.getByName(agentId)
    expect(await runInDurableObject(stub, (_, state) => state.storage.kv.get(STATUS_KEY))).toBe(
      'active',
    )
    // The registry holds the tombstone, but this object's storage was left behind.
    await updateAgentStatus(management, { agentId, status: 'deleted' })
    await evictDurableObject(stub)

    expect(await rpcRejection(stub.stop())).toMatch(/agent_unavailable: .* is purged/)
    // Readable again only to look: the refused call broke that stub, so a new one wakes it.
    await updateAgentStatus(management, { agentId, status: 'deleting' })
    const fresh = env.AGENTS.getByName(agentId)
    expect(await runInDurableObject(fresh, (_, state) => state.storage.kv.get(STATUS_KEY))).toBe(
      undefined,
    )
  })

  it('keeps the object deleting when a stop arrives late', async () => {
    const agentId = await newAgentId()
    await agentService().deleteAgent(agentId)
    const stub = env.AGENTS.getByName(agentId)
    expect(await stub.stop()).toMatchObject({ status: 'deleting' })
    expect(await runInDurableObject(stub, (_, state) => state.storage.kv.get(STATUS_KEY))).toBe(
      'deleting',
    )
  })

  it('rolls back a write for an agent that was deleted before it committed', async () => {
    const agentId = await newAgentId()
    await agentService().deleteAgent(agentId)
    const opId = uuidv7()
    const [fence, release] = agentWriteFence(management, agentId)
    const failure = await runBatch(management, [
      fence,
      auditStatement(management, {
        opId,
        at: Date.now(),
        source: 'system',
        action: 'agent.rename',
        targetKind: 'agent',
        targetId: agentId,
        detail: {},
      }),
      release,
    ]).then(
      () => undefined,
      (error: unknown) => error,
    )
    expect(isConstraintError(failure)).toBe(true)
    expect(await auditByOpId(management, opId)).toBeUndefined()
  })

  it('retries a stop that failed at delete time on the next cron run', async () => {
    const agentId = await newAgentId()
    const cancel = vi.spyOn(Agent.prototype, 'cancel').mockRejectedValueOnce(new Error('busy'))
    expect(await rpcRejection(agentService().deleteAgent(agentId))).toMatch(/busy/)
    cancel.mockRestore()
    expect((await findAgentById(management, agentId))?.status).toBe('deleting')
    const unstopped = async () =>
      (await listUnstoppedDeletes(management, 100)).map((row) => row.agentId)
    expect(await unstopped()).toContain(agentId)
    await purgeAgents(call(Date.now()))
    expect(await unstopped()).not.toContain(agentId)
  })

  it('purges nothing while the object never confirms its stop', async () => {
    const { agentId } = await populatedAgent()
    const cancel = vi.spyOn(Agent.prototype, 'cancel').mockRejectedValue(new Error('busy'))
    expect(await rpcRejection(agentService().deleteAgent(agentId))).toMatch(/busy/)
    await purgeAgents(call(later()))
    const due = await listDuePurges(management, later(), 1_000)
    expect(due.map((row) => row.agentId)).not.toContain(agentId)
    expect(await rpcRejection(purgeLater(agentId))).toMatch(/busy/)

    expect((await findAgentById(management, agentId))?.purgeState).toBe('management')
    expect(
      (await listAllConfigVersions(management)).filter((version) => version.agentId === agentId),
    ).not.toEqual([])
    expect(await listActiveRecordContents(db, agentScope(agentId))).toEqual(['Own'])
    expect(await r2Keys(agentId)).not.toEqual([])
    cancel.mockRestore()
    expect((await purgeLater(agentId)).status).toBe('deleted')
  })

  it('audits no activation when a delete landed first', async () => {
    const agentId = await newAgentId()
    await holdStatus(agentId, 'provisioning')
    const gate = Promise.withResolvers<void>()
    const reached = Promise.withResolvers<void>()
    let activating = false
    const real = managementDb(env.MANAGEMENT_DB)
    const held = new Proxy(real, {
      get(target, key) {
        if (key === 'prepare')
          return (sql: string) => {
            if (sql.includes("status = 'provisioning'")) activating = true
            return target.prepare(sql)
          }
        if (key === 'batch')
          return async (statements: D1PreparedStatement[]) => {
            if (activating) {
              activating = false
              reached.resolve()
              await gate.promise
            }
            return target.batch(statements)
          }
        const value: unknown = Reflect.get(target, key)
        return typeof value === 'function' ? value.bind(target) : value
      },
    })
    const finishing = finishProvisioning({ ...call(Date.now()), db: held }, agentId)
    await reached.promise
    await agentService().deleteAgent(agentId)
    gate.resolve()
    expect((await finishing).status).toBe('deleting')
    const actions = (await listAuditByTarget(management, { targetId: agentId })).map(
      (row) => row.action,
    )
    expect(actions).toContain('agent.delete')
    expect(actions).not.toContain('agent.activate')
  })

  it('activates and audits an agent renamed while it was being activated', async () => {
    const agentId = await newAgentId()
    await holdStatus(agentId, 'provisioning')
    const gate = Promise.withResolvers<void>()
    const reached = Promise.withResolvers<void>()
    let activating = false
    const real = managementDb(env.MANAGEMENT_DB)
    const held = new Proxy(real, {
      get(target, key) {
        if (key === 'prepare')
          return (sql: string) => {
            if (sql.includes("status = 'provisioning'")) activating = true
            return target.prepare(sql)
          }
        if (key === 'batch')
          return async (statements: D1PreparedStatement[]) => {
            if (activating) {
              activating = false
              reached.resolve()
              await gate.promise
            }
            return target.batch(statements)
          }
        const value: unknown = Reflect.get(target, key)
        return typeof value === 'function' ? value.bind(target) : value
      },
    })
    const finishing = finishProvisioning({ ...call(Date.now()), db: held }, agentId)
    await reached.promise
    // Its clock is ahead of the activation's, so its write is newer than the one the activation read.
    await renameAgent(call(Date.now() + 60_000), agentId, { displayName: 'Renamed' })
    gate.resolve()
    expect((await finishing).status).toBe('active')
    const actions = (await listAuditByTarget(management, { targetId: agentId })).map(
      (row) => row.action,
    )
    expect(actions).toContain('agent.activate')
  })

  it('lets the failing stops take turns with the others', async () => {
    const cancel = vi.spyOn(Agent.prototype, 'cancel').mockRejectedValue(new Error('busy'))
    const [first, second] = [await newAgentId(), await newAgentId()]
    expect(await rpcRejection(agentService().deleteAgent(first))).toMatch(/busy/)
    await purgeAgents(call(Date.now()))
    expect(await rpcRejection(agentService().deleteAgent(second))).toMatch(/busy/)
    const order = (await listUnstoppedDeletes(management, 1_000))
      .map((row) => row.agentId)
      .filter((id) => id === first || id === second)
    expect(order).toEqual([second, first])
    cancel.mockRestore()
    // Leave no due agent ahead of the cron purges the later tests run.
    for (const agentId of [first, second])
      expect((await purgeLater(agentId)).status).toBe('deleted')
  })

  it('reports a version a deleting agent never applies as failed', async () => {
    const agentId = await newAgentId()
    await agentService().deleteAgent(agentId)
    // A version written before the delete that the object had not applied yet.
    await updateAgentVersions(management, { agentId, currentVersion: 2, appliedVersion: 1 })
    const apply = vi.spyOn(Agent.prototype, 'applyConfig')
    expect(await pushDesired(call(Date.now()), agentId)).toEqual({
      state: 'failed',
      appliedVersion: 1,
    })
    expect(apply).not.toHaveBeenCalled()
    expect((await purgeLater(agentId)).status).toBe('deleted')
  })
})

describe('purge', () => {
  it('removes the agent data, keeps shared data and the tombstone, and frees the slug', async () => {
    const { agentId, slug } = await populatedAgent()
    expect(await storedNames(agentId)).not.toEqual([])
    await agentService().deleteAgent(agentId)
    // The cron purges every due agent.
    const result = await purgeAgents(call(later()))
    expect(result.purged).toBeGreaterThanOrEqual(1)

    const row = await findAgentById(management, agentId)
    expect(row).toMatchObject({ status: 'deleted', purgeState: 'done', slug: null })
    expect(
      (await listAllConfigVersions(management)).filter((version) => version.agentId === agentId),
    ).toEqual([])
    expect(
      (await listAllCredentialGrants(management)).filter((grant) => grant.agentId === agentId),
    ).toEqual([])
    expect(
      (await listAllAgentCredentialRefs(management)).filter((ref) => ref.agentId === agentId),
    ).toEqual([])
    expect(await listActiveRecordContents(db, agentScope(agentId))).toEqual([])
    expect(await listActiveRecordContents(db, 'shared:team')).toContain(`Shared from ${agentId}`)
    expect(await r2Keys(agentId)).toEqual([])
    expect(await storedNames(agentId)).toEqual([])
    expect(
      (await listAuditByTarget(management, { targetId: agentId })).map((a) => a.action),
    ).toEqual(
      expect.arrayContaining([
        'agent.delete',
        'agent.purge.management',
        'agent.purge.memory',
        'agent.purge.archive',
        'agent.purge.object',
        'agent.purge',
      ]),
    )
    // The UUID stays taken by the tombstone, and the slug can name a new agent.
    const again = await agentService().createAgent({
      requestId: uuidv7(),
      displayName: 'Reuses the slug',
      slug,
      settings: { ...defaultAgentSettings(env), credentials: await testCredentialRefs() },
    })
    expect(again.agentId).not.toBe(agentId)
    // Running it again changes nothing.
    expect(await purgeLater(agentId)).toMatchObject({ status: 'deleted', purgeState: 'done' })
    expect(await storedNames(agentId)).toEqual([])
  })

  it('refuses a usage page read before the removal deleted its checkpoint', async () => {
    const agentId = await newAgentId()
    await agentService().deleteAgent(agentId)
    expect(await purgeLater(agentId)).toMatchObject({ status: 'deleted', purgeState: 'done' })
    const row = usageRecord({
      chargedAgentId: agentId,
      credentialId: null,
      credentialKind: 'api_key',
    })
    await expect(
      ingestUsage(management, agentId, 0, { rows: [row], through: 1, more: false }, Date.now()),
    ).rejects.toSatisfy(isConstraintError)
    expect(await usageCheckpoint(management, agentId)).toBeUndefined()
    expect(await listUsageDailyByAgent(management, { chargedAgentId: agentId })).toEqual([])
  })

  it('finishes a removal whose outcome was lost without reading the removed storage', async () => {
    const agentId = await newAgentId()
    await agentService().deleteAgent(agentId)
    const purge = vi.spyOn(Agent.prototype, 'purgeStorage').mockImplementationOnce(async function (
      this: Agent,
    ) {
      purge.mockRestore()
      await this.purgeStorage()
      throw new Error('connection lost')
    })
    await expect(purgeLater(agentId)).rejects.toThrow('connection lost')
    expect((await findAgentById(management, agentId))?.purgeState).toBe('done')

    const acknowledge = vi.spyOn(Agent.prototype, 'acknowledgeUsage')
    expect(await purgeLater(agentId)).toMatchObject({ status: 'deleted', purgeState: 'done' })
    expect(acknowledge).not.toHaveBeenCalled()
    expect(await storedNames(agentId)).toEqual([])
  })

  it('removes at most a batch of each memory table at a time, revision claims included', async () => {
    const agentId = uuidv7()
    const bystander = await bystanderMemory()
    await insertTestSkills(db, { agentId, count: 1_200 })
    const own = await write({
      scope: agentScope(agentId),
      kind: 'fact',
      content: 'Own',
      sourceAgentId: agentId,
    })
    await runBatch(db, [
      claimRevision(db, context(), 'checkpoint', agentId, 1),
      claimRevision(db, context(), 'skill', `${agentId}/skill-1`, 1),
      claimRevision(db, context(), 'record', own, 1),
    ])
    await purgeAgentMemoryBatch(db, agentId, 500)
    expect(await countAgentSkills(db, agentId)).toBe(700)
    while ((await purgeAgentMemoryBatch(db, agentId, 500)) > 0);
    expect(await countAgentSkills(db, agentId)).toBe(0)
    const claims = (await listAllRevisionClaims(db)).filter(
      (claim) => claim.targetId === own || claim.targetId.startsWith(agentId),
    )
    expect(claims).toEqual([])
    expect(await listActiveRecordContents(db, agentScope(agentId))).toEqual([])
    expect(await bystander.counts()).toEqual(bystander.before)
  })

  it('shares one batch limit between the record and the skill and task rows of a table', async () => {
    const agentId = uuidv7()
    const bystander = await bystanderMemory()
    const own = await write({
      scope: agentScope(agentId),
      kind: 'fact',
      content: 'Mixed history',
      sourceAgentId: agentId,
    })
    const task = `${agentId}/task-1`
    await insertTestLedgerRows(db, { target: 'record', targetId: own, count: 500 })
    await insertTestLedgerRows(db, { target: 'task', targetId: task, count: 500 })
    await insertTestRevisionClaims(db, { target: 'record', targetId: own, count: 500 })
    await insertTestRevisionClaims(db, { target: 'task', targetId: task, count: 500 })
    const ledger = async () => (await countLedgerRows(db, own)) + (await countLedgerRows(db, task))
    const claims = async () =>
      (await countRevisionClaims(db, own)) + (await countRevisionClaims(db, task))
    const before = { ledger: await ledger(), claims: await claims() }

    await purgeAgentMemoryBatch(db, agentId, 500)
    expect(before.ledger - (await ledger())).toBe(500)
    expect(before.claims - (await claims())).toBe(500)
    while ((await purgeAgentMemoryBatch(db, agentId, 500)) > 0);
    expect(await ledger()).toBe(0)
    expect(await claims()).toBe(0)
    expect(await bystander.counts()).toEqual(bystander.before)
  })

  it('archives no more of a deleted agent', async () => {
    const agentId = await newAgentId()
    mockModel({ usage: COMPACT_AFTER_TURN_7 })
    await compactedAgent(agentId, 'doomed-archive')
    await agentService().deleteAgent(agentId)

    expect(await env.AGENTS.getByName(agentId).prune({ force: true })).toBe('nothing')
    expect(await r2Keys(agentId)).toEqual([])
  })

  it('confirms the stop of a deleted agent only after an archive pass in flight ended', async () => {
    const agentId = await newAgentId()
    mockModel({ usage: COMPACT_AFTER_TURN_7 })
    await compactedAgent(agentId, 'doomed-in-flight')
    let ended = false
    const pass = env.AGENTS.getByName(agentId)
      .prune({ force: true })
      .then((outcome) => {
        ended = true
        return outcome
      })
    await agentService().deleteAgent(agentId)

    expect(ended).toBe(true)
    expect(await pass).toBe('pruned')
  })

  it('resumes from the step that failed', async () => {
    const { agentId } = await populatedAgent()
    await agentService().deleteAgent(agentId)
    const list = vi.spyOn(env.ARCHIVE, 'list').mockRejectedValueOnce(new Error('R2 is down'))
    expect(await rpcRejection(purgeLater(agentId))).toMatch(/R2 is down/)
    expect((await findAgentById(management, agentId))?.purgeState).toBe('archive')
    list.mockRestore()
    expect(await purgeLater(agentId)).toMatchObject({ status: 'deleted', purgeState: 'done' })
    expect(await r2Keys(agentId)).toEqual([])
  })

  it('tries the due agents not tried recently first', async () => {
    const [first, second] = [await newAgentId(), await newAgentId()]
    await agentService().deleteAgent(first)
    await agentService().deleteAgent(second)
    const order = async () =>
      (await listDuePurges(management, later(), 1_000))
        .map((row) => row.agentId)
        .filter((id) => id === first || id === second)
    expect(await order()).toEqual([first, second])
    await markPurgeAttempted(management, first, Date.now())
    expect(await order()).toEqual([second, first])
  })

  it('drains the artifacts while a long transcript archive takes several runs', async () => {
    const { agentId } = await populatedAgent()
    await agentService().deleteAgent(agentId)
    const [archive, artifacts] = agentR2Prefixes(agentId)
    const remove = env.ARCHIVE.delete.bind(env.ARCHIVE)
    // The transcript archive never runs out within one run's budget.
    const spy = vi
      .spyOn(env.ARCHIVE, 'delete')
      .mockImplementation(async (keys) =>
        [keys].flat().every((key) => key.startsWith(archive)) ? undefined : remove(keys),
      )
    expect(await purgeLater(agentId)).toMatchObject({ status: 'deleting', purgeState: 'archive' })
    spy.mockRestore()
    expect((await env.ARCHIVE.list({ prefix: artifacts })).objects).toEqual([])
    expect(await purgeLater(agentId)).toMatchObject({ status: 'deleted', purgeState: 'done' })
  })

  it('never recreates a purged object from late jobs, sweeps, or messages', async () => {
    const { agentId } = await populatedAgent()
    await agentService().deleteAgent(agentId)
    await purgeLater(agentId)
    expect(await storedNames(agentId)).toEqual([])

    const status = await memoryAgent().enqueue({
      kind: 'extract',
      sourceAgentId: agentId,
      afterEntry: 0,
    })
    await expect
      .poll(async () => (await memoryAgent().jobStatus(status.jobId))?.outcome, {
        timeout: 10_000,
      })
      .toBe('declined')
    await aggregateUsage(call(Date.now()))
    expect(
      await rpcRejection(agentService().sendMessage(agentId, { requestId: 'y', content: 'Hi' })),
    ).toMatch(/agent_unavailable/)
    expect(await rpcRejection(agentService().deleteAgent(agentId))).toBe('accepted')
    expect(await storedNames(agentId)).toEqual([])
  })

  it('stops a run whose purge lease another run took over, committing none of its steps', async () => {
    const agentId = await newAgentId()
    await agentService().deleteAgent(agentId)
    const gate = Promise.withResolvers<void>()
    const reached = Promise.withResolvers<void>()
    let stepping = false
    const real = managementDb(env.MANAGEMENT_DB)
    const stalled = new Proxy(real, {
      get(target, key) {
        if (key === 'prepare')
          return (sql: string) => {
            if (sql.includes('SET purge_state')) stepping = true
            return target.prepare(sql)
          }
        if (key === 'batch')
          return async (statements: D1PreparedStatement[]) => {
            if (stepping) {
              stepping = false
              reached.resolve()
              await gate.promise
            }
            return target.batch(statements)
          }
        const value: unknown = Reflect.get(target, key)
        return typeof value === 'function' ? value.bind(target) : value
      },
    })
    const stale = continuePurge({ ...call(later()), db: stalled }, agentId)
    await reached.promise
    // The stalled run's lease lapses, and another run takes the purge over.
    const takeover = Date.now() + 16 * 60_000
    expect(
      await claimPurgeLease(management, {
        agentId,
        leaseId: uuidv7(),
        now: takeover,
        until: takeover + 15 * 60_000,
      }),
    ).toBe(true)
    gate.resolve()

    expect((await stale).held).toBe('lease')
    expect((await findAgentById(management, agentId))?.purgeState).toBe('management')
    // Nothing else of the step committed either: its configuration and its audit row.
    expect(
      (await listAllConfigVersions(management)).filter((row) => row.agentId === agentId),
    ).not.toEqual([])
    const actions = (await listAuditByTarget(management, { targetId: agentId })).map(
      (row) => row.action,
    )
    expect(actions).not.toContain('agent.purge.management')
  })

  it('removes nothing more for a run that lost its lease before deciding the agent purged', async () => {
    const agentId = await newAgentId()
    await agentService().deleteAgent(agentId)
    await updateAgentPurgeState(management, { agentId, purgeState: 'done' })
    await upsertTestIngestionCaughtUp(management, { at: Date.now() })
    const gate = Promise.withResolvers<void>()
    const reached = Promise.withResolvers<void>()
    let ending = false
    const real = managementDb(env.MANAGEMENT_DB)
    const stalled = new Proxy(real, {
      get(target, key) {
        if (key === 'prepare')
          return (sql: string) => {
            if (sql.includes("SET status = 'deleted'")) ending = true
            return target.prepare(sql)
          }
        if (key === 'batch')
          return async (statements: D1PreparedStatement[]) => {
            if (ending) {
              ending = false
              reached.resolve()
              await gate.promise
            }
            return target.batch(statements)
          }
        const value: unknown = Reflect.get(target, key)
        return typeof value === 'function' ? value.bind(target) : value
      },
    })
    const stale = continuePurge({ ...call(later()), db: stalled }, agentId)
    await reached.promise
    const takeover = Date.now() + 16 * 60_000
    expect(
      await claimPurgeLease(management, {
        agentId,
        leaseId: uuidv7(),
        now: takeover,
        until: takeover + 15 * 60_000,
      }),
    ).toBe(true)
    gate.resolve()

    expect((await stale).held).toBe('lease')
    expect((await findAgentById(management, agentId))?.status).toBe('deleting')
    // The usage checkpoint stays, so a late usage page cannot start counting from zero again.
    expect(await getUsageIngestionByAgent(management, { agentId })).not.toBeNull()
    const actions = (await listAuditByTarget(management, { targetId: agentId })).map(
      (row) => row.action,
    )
    expect(actions).not.toContain('agent.purge')
  })

  it('reports no held purge for a run whose lease was taken over by a run that finished it', async () => {
    const agentId = await newAgentId()
    await agentService().deleteAgent(agentId)
    await updateAgentPurgeState(management, { agentId, purgeState: 'done' })
    const gate = Promise.withResolvers<void>()
    const reached = Promise.withResolvers<void>()
    let ending = false
    const real = managementDb(env.MANAGEMENT_DB)
    const stalled = new Proxy(real, {
      get(target, key) {
        if (key === 'prepare')
          return (sql: string) => {
            if (sql.includes("SET status = 'deleted'")) ending = true
            return target.prepare(sql)
          }
        if (key === 'batch')
          return async (statements: D1PreparedStatement[]) => {
            if (ending) {
              ending = false
              reached.resolve()
              await gate.promise
            }
            return target.batch(statements)
          }
        const value: unknown = Reflect.get(target, key)
        return typeof value === 'function' ? value.bind(target) : value
      },
    })
    const stale = continuePurge({ ...call(later()), db: stalled }, agentId)
    await reached.promise
    const now = Date.now.bind(Date)
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => now() + 16 * 60_000)
    expect((await continuePurge(call(later()), agentId)).row.status).toBe('deleted')
    clock.mockRestore()
    gate.resolve()

    const result = await stale
    expect(result.row.status).toBe('deleted')
    expect(result.held).toBeNull()
  })

  it('erases and refuses a call that wakes the object once the purge decided to remove it', async () => {
    const agentId = await newAgentId()
    await holdStatus(agentId, 'active')
    const stub = env.AGENTS.getByName(agentId)
    await updateAgentStatus(management, { agentId, status: 'deleting' })
    await updateAgentPurgeState(management, { agentId, purgeState: 'done' })
    await evictDurableObject(stub)

    // A run that stalled past its lease acknowledges usage before the removal commits.
    expect(await rpcRejection(stub.acknowledgeUsage(0))).toMatch(/agent_unavailable: .* is purged/)
    // Readable again only to look: the refused call broke that stub, so a new one wakes it.
    await updateAgentPurgeState(management, { agentId, purgeState: 'object' })
    const fresh = env.AGENTS.getByName(agentId)
    expect(await runInDurableObject(fresh, (_, state) => state.storage.kv.get(STATUS_KEY))).toBe(
      undefined,
    )
  })

  it('stops a memory job still running about a deleted agent before removing its memory', async () => {
    const agentId = await newAgentId()
    const started = Promise.withResolvers<void>()
    vi.spyOn(globalThis, 'fetch').mockImplementation(
      (_input, init) =>
        new Promise<Response>((_resolve, reject) => {
          started.resolve()
          init?.signal?.addEventListener('abort', () => reject(new Error('aborted')), {
            once: true,
          })
        }),
    )
    const { jobId } = await memoryAgent().enqueue({
      kind: 'remember',
      sourceAgentId: agentId,
      content: 'Still running',
      sourceEntries: { from: 1, to: 1 },
    })
    await started.promise
    await agentService().deleteAgent(agentId)
    await write({
      scope: agentScope(agentId),
      kind: 'fact',
      content: 'Own',
      sourceAgentId: agentId,
    })
    const later = Date.now() + PURGE_GRACE_MS + 60_000

    await purgeAgent(call(later), agentId)
    expect((await findAgentById(management, agentId))?.purgeState).toBe('memory')
    expect(await listActiveRecordContents(db, agentScope(agentId))).toEqual(['Own'])
    await expect
      .poll(async () => (await memoryAgent().jobStatus(jobId))?.status, { timeout: 10_000 })
      .not.toBe('running')

    await purgeAgent(call(later), agentId)
    expect(await listActiveRecordContents(db, agentScope(agentId))).toEqual([])
    expect((await memoryAgent().jobStatus(jobId))?.outcome).toBe('declined')
  })

  it('declines queued memory jobs about a deleted agent', async () => {
    const agentId = await newAgentId()
    await agentService().deleteAgent(agentId)
    const status = await memoryAgent().enqueue({
      kind: 'remember',
      sourceAgentId: agentId,
      content: 'Too late',
      sourceEntries: { from: 1, to: 1 },
    })
    await expect
      .poll(async () => (await memoryAgent().jobStatus(status.jobId))?.outcome, {
        timeout: 10_000,
      })
      .toBe('declined')
  })
})
