/**
 * Each anomaly of the daily consistency check is created and found, fixed only where the fix
 * repeats a commitment, and a run over many rows or a failing check resumes.
 *
 * @module
 */
import { runInDurableObject } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vite-plus/test'
import { isConstraintError } from '../../lib/errors.ts'
import { runBatch } from '../../lib/reylo.ts'
import { uuidv7 } from '../../lib/uuid.ts'
import { openLocalDb } from '../../agent/local-db/local.ts'
import { agentScope } from '../../memory/store/db.ts'
import { bumpScope, claimRevision } from '../../memory/store/statements.repository.ts'
import { agentService, management, newAgentId, seedOnce } from '../../testing/management.ts'
import { context, db as memory, write } from '../../testing/memory.ts'
import { modelResponse } from '../../testing/rpc.ts'
import {
  insertFullUsage,
  insertTestLedgerRows,
  listAuditByTarget,
  listUsageDailyByAgent,
  updateAgentStatus,
  updateAgentVersionsStatement,
  updateCredentialStatus,
} from '../../testing/test-db.repository.ts'
import { usageRecord } from '../../testing/usage.ts'
import { defaultAgentSettings } from '../config.ts'
import { managementDb } from '../db.ts'
import { createAgentModels } from '../models.ts'
import { findAgentById, insertAgentStatement } from '../registry.repository.ts'
import { insertConfigVersionStatement } from '../versions.repository.ts'
import { moveConsistencyCursor, readConsistencyCursors } from '../consistency.repository.ts'
import { claimPurgeLease, releasePurgeLease } from '../purge.repository.ts'
import { ingestUsage } from '../usage.service.ts'
import { CHECK_LIMIT, checkConsistency, consistencyReport } from './consistency.service.ts'
import { upsertSetting } from '../settings.repository.ts'
import { PURGE_GRACE_MS } from './lifecycle.service.ts'
import { agentR2Prefixes, continuePurge, purgeAgent } from './purge.service.ts'
// Load the provider outside short-lived DO requests.
import '@earendil-works/pi-ai/api/openai-responses'

beforeAll(seedOnce)
afterEach(() => vi.restoreAllMocks())

const HOUR = 60 * 60_000
const DAY = 24 * HOUR

function call(now = Date.now()) {
  return {
    env,
    db: managementDb(env.MANAGEMENT_DB),
    models: createAgentModels(),
    source: 'system' as const,
    now,
  }
}

/** Run checks until every cursor has reached the end, and return all findings. */
async function checkAll(now = Date.now()) {
  const findings = []
  for (let run = 0; run < 10; run++) {
    const report = await checkConsistency(call(now))
    findings.push(...report.findings)
    if (report.complete) return findings
  }
  throw new Error('The consistency check never completed')
}

function findingsOf<F extends { check: string; agentId: string }>(
  findings: F[],
  check: string,
  agentId: string,
): F[] {
  return findings.filter((finding) => finding.check === check && finding.agentId === agentId)
}

/** Make every call to the object of `agentId` throw. */
async function failObject(agentId: string) {
  const objectName = (await findAgentById(management, agentId))?.objectName
  const getByName = env.AGENTS.getByName.bind(env.AGENTS)
  vi.spyOn(env.AGENTS, 'getByName').mockImplementation((name, options) => {
    if (name === objectName) throw new Error('object unreachable')
    return getByName(name, options)
  })
}

/** Settings on a provider no test registers a credential for. */
const uncoveredSettings = () => ({
  ...defaultAgentSettings(env),
  model: { provider: 'google', modelId: 'gemini-2.5-flash' },
})

/** A new agent on anthropic whose credential needs signing in again. */
async function reauthAgent() {
  const credential = await agentService().putCredential({
    requestId: uuidv7(),
    provider: 'anthropic',
    secret: `sk-consistency-${uuidv7()}`,
  })
  const agentId = await newAgentId(undefined, {
    ...defaultAgentSettings(env),
    model: { provider: 'anthropic', modelId: 'claude-haiku-4-5' },
  })
  await updateCredentialStatus(management, {
    credentialId: credential.credentialId,
    status: 'needs_reauth',
  })
  return { agentId, credentialId: credential.credentialId }
}

describe('reported anomalies', () => {
  it('reports an agent whose provider credential needs signing in again', async () => {
    const { agentId, credentialId } = await reauthAgent()
    const found = findingsOf(await checkAll(), 'credential_status', agentId)
    expect(found).toEqual([
      expect.objectContaining({
        action: 'reported',
        credentialId,
        detail: 'anthropic credential is needs_reauth',
        facts: { provider: 'anthropic', credentialStatus: 'needs_reauth' },
      }),
    ])
  })

  it('reports an agent with no credential for its model provider', async () => {
    const agentId = uuidv7()
    const now = Date.now()
    await runBatch(management, [
      insertAgentStatement(management, {
        agentId,
        objectName: agentId,
        kind: 'working',
        displayName: 'uncovered',
        slug: null,
        status: 'active',
        currentVersion: 1,
        createdAt: now,
        updatedAt: now,
      }),
      insertConfigVersionStatement(management, {
        agentId,
        version: 1,
        settingsJson: JSON.stringify(uncoveredSettings()),
        schemaVersion: 1,
        source: 'system',
        comment: null,
        createdAt: now,
      }),
    ])
    expect(findingsOf(await checkAll(), 'coverage', agentId)).toEqual([
      expect.objectContaining({
        action: 'reported',
        facts: { provider: 'google' },
      }),
    ])
  })

  it('reports a revoked provider credential as missing coverage, not as its status', async () => {
    const credential = await agentService().putCredential({
      requestId: uuidv7(),
      provider: 'xai',
      secret: `xai-consistency-${uuidv7()}`,
    })
    const agentId = await newAgentId(undefined, {
      ...defaultAgentSettings(env),
      model: { provider: 'xai', modelId: 'grok-4.3' },
    })
    await agentService().revokeCredential(credential.credentialId)
    const findings = await checkAll()
    expect(findingsOf(findings, 'coverage', agentId)).toEqual([
      expect.objectContaining({ action: 'reported', facts: { provider: 'xai' } }),
    ])
    expect(findingsOf(findings, 'credential_status', agentId)).toEqual([])
  })

  it.each(['provisioning', 'pausing'] as const)(
    'skips an agent in %s for credentials, coverage, and version drift',
    async (status) => {
      const { agentId: referencing } = await reauthAgent()
      await updateAgentStatus(management, { agentId: referencing, status })
      const uncovered = uuidv7()
      const now = Date.now()
      await runBatch(management, [
        insertAgentStatement(management, {
          agentId: uncovered,
          objectName: uncovered,
          kind: 'working',
          displayName: 'mid-change',
          slug: null,
          status,
          currentVersion: 1,
          createdAt: now,
          updatedAt: now,
        }),
        insertConfigVersionStatement(management, {
          agentId: uncovered,
          version: 1,
          settingsJson: JSON.stringify(uncoveredSettings()),
          schemaVersion: 1,
          source: 'system',
          comment: null,
          createdAt: now,
        }),
      ])
      const findings = await checkAll(now + 2 * HOUR)
      expect(findingsOf(findings, 'credential_status', referencing)).toEqual([])
      expect(findingsOf(findings, 'coverage', uncovered)).toEqual([])
      expect(findingsOf(findings, 'version_drift', uncovered)).toEqual([])
    },
  )

  it('reports memory of unregistered and deleted agents, but not of a deleting one', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => modelResponse())
    const unregistered = uuidv7()
    const deleting = await newAgentId()
    const active = await newAgentId()
    for (const agentId of [unregistered, deleting, active])
      await write({
        scope: agentScope(agentId),
        kind: 'fact',
        content: 'Kept',
        sourceAgentId: agentId,
      })
    await agentService().deleteAgent(deleting)
    const findings = await checkAll()
    expect(findingsOf(findings, 'orphan_memory', unregistered)).toEqual([
      expect.objectContaining({
        detail: 'memory of an unregistered agent',
        facts: { agentStatus: 'unregistered' },
        action: 'reported',
      }),
    ])
    expect(findingsOf(findings, 'orphan_memory', deleting)).toEqual([])
    expect(findingsOf(findings, 'orphan_memory', active)).toEqual([])
  })
})

describe('memory owned by an agent outside its records', () => {
  it('reports an unregistered agent known only by its scope revision or checkpoint claim', async () => {
    const [revised, claimed, skilled] = [uuidv7(), uuidv7(), uuidv7()]
    await runBatch(memory, [
      bumpScope(memory, context(), agentScope(revised)),
      claimRevision(memory, context(), 'checkpoint', claimed, 1),
      claimRevision(memory, context(), 'skill', `${skilled}/deploy`, 1),
    ])
    const findings = await checkAll()
    for (const agentId of [revised, claimed, skilled])
      expect(findingsOf(findings, 'orphan_memory', agentId)).toEqual([
        expect.objectContaining({ detail: 'memory of an unregistered agent' }),
      ])
  })

  it('reports an unregistered agent known only by the history of its tasks or skills', async () => {
    const [tasked, skilled, record] = [uuidv7(), uuidv7(), uuidv7()]
    await insertTestLedgerRows(memory, { target: 'task', targetId: `${tasked}/report`, count: 1 })
    await insertTestLedgerRows(memory, { target: 'skill', targetId: `${skilled}/deploy`, count: 1 })
    // A record's history names the record, not an agent.
    await insertTestLedgerRows(memory, { target: 'record', targetId: record, count: 1 })
    const findings = await checkAll()
    for (const agentId of [tasked, skilled])
      expect(findingsOf(findings, 'orphan_memory', agentId)).toEqual([
        expect.objectContaining({ detail: 'memory of an unregistered agent' }),
      ])
    expect(findingsOf(findings, 'orphan_memory', record)).toEqual([])
  })
})

describe('fixed anomalies', () => {
  it('resumes a purge stuck for a day', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => modelResponse())
    const agentId = await newAgentId()
    await agentService().deleteAgent(agentId)
    const later = Date.now() + PURGE_GRACE_MS + 2 * DAY
    expect(findingsOf(await checkAll(later), 'stuck_purge', agentId)).toEqual([
      expect.objectContaining({
        action: 'resumed',
        detail: 'purge stuck at management; now deleted',
        facts: { purgeFrom: 'management', purgeTo: 'deleted' },
      }),
    ])
    expect((await findAgentById(management, agentId))?.status).toBe('deleted')
  })

  it('counts a purge that used up its run bounds as resumed, not as needing the operator', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => modelResponse())
    const agentId = await newAgentId()
    await agentService().deleteAgent(agentId)
    const [archive] = agentR2Prefixes(agentId)
    await env.ARCHIVE.put(`${archive}object`, 'x')
    // The archive never drains within a run, as with a very long transcript archive.
    vi.spyOn(env.ARCHIVE, 'delete').mockResolvedValue()
    const due = Date.now() + PURGE_GRACE_MS + DAY
    expect(await purgeAgent(call(due), agentId)).toMatchObject({ purgeState: 'archive' })
    expect(findingsOf(await checkAll(due + 2 * DAY), 'stuck_purge', agentId)).toEqual([
      expect.objectContaining({
        action: 'resumed',
        detail: 'purge stuck at archive; now archive, continuing within run bounds',
        facts: { purgeFrom: 'archive', purgeTo: 'archive' },
      }),
    ])
  })

  it('re-pushes a version left unapplied for more than an hour', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => modelResponse())
    const agentId = await newAgentId()
    // Version 1 exists; the registry claims the object has not applied it.
    await runBatch(management, [
      updateAgentVersionsStatement(management, { agentId, currentVersion: 1, appliedVersion: 0 }),
    ])
    expect(findingsOf(await checkAll(Date.now() + 2 * HOUR), 'version_drift', agentId)).toEqual([
      expect.objectContaining({
        action: 'repushed',
        detail: 'applied 0 of 1; after re-push 1',
        facts: {
          appliedVersion: 0,
          currentVersion: 1,
          repush: { state: 'stale', appliedVersion: 1 },
        },
      }),
    ])
    expect((await findAgentById(management, agentId))?.appliedVersion).toBe(1)
  })
})

describe('bounded and resumable runs', () => {
  it('reports a re-push that does not apply instead of claiming it', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => modelResponse())
    const failing = await newAgentId()
    const healthy = await newAgentId()
    for (const agentId of [failing, healthy]) {
      await runBatch(management, [
        updateAgentVersionsStatement(management, { agentId, currentVersion: 1, appliedVersion: 0 }),
      ])
    }
    await failObject(failing)
    const findings = await checkAll(Date.now() + 2 * HOUR)
    expect(findingsOf(findings, 'version_drift', failing)).toEqual([
      expect.objectContaining({
        action: 'reported',
        detail: 'applied 0 of 1; re-push did not apply (failed)',
        facts: {
          appliedVersion: 0,
          currentVersion: 1,
          repush: { state: 'failed', appliedVersion: 0 },
        },
      }),
    ])
    expect(findingsOf(findings, 'version_drift', healthy)).toEqual([
      expect.objectContaining({ action: 'repushed' }),
    ])
  })

  it('reports an agent whose purge fails and resumes the rest of the page', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => modelResponse())
    const failing = await newAgentId()
    const healthy = await newAgentId()
    for (const agentId of [failing, healthy]) await agentService().deleteAgent(agentId)
    await failObject(failing)
    const findings = await checkAll(Date.now() + PURGE_GRACE_MS + 2 * DAY)
    expect(findingsOf(findings, 'stuck_purge', failing)).toEqual([
      expect.objectContaining({
        action: 'reported',
        detail: 'purge stuck at management; resuming failed (Error)',
        facts: { purgeFrom: 'management', failure: 'Error' },
      }),
    ])
    expect(findingsOf(findings, 'stuck_purge', healthy)).toEqual([
      expect.objectContaining({
        action: 'resumed',
        detail: 'purge stuck at management; now deleted',
        facts: { purgeFrom: 'management', purgeTo: 'deleted' },
      }),
    ])
  })

  it('starts over from an unreadable stored report', async () => {
    await upsertSetting(management, 'consistency_report', JSON.stringify({ findings: 'old' }))
    expect(await consistencyReport(call())).toBeUndefined()
    const report = await checkConsistency(call())
    expect(await consistencyReport(call())).toEqual(report)
  })

  it('moves a cursor only from the one a run read, so a late run never moves it back', async () => {
    const check = `test-${uuidv7()}`
    const cursor = async () => (await readConsistencyCursors(management)).get(check)
    await moveConsistencyCursor(management, check, undefined, 'b')
    // A run that read no cursor finishes its first page after another run moved past it.
    await moveConsistencyCursor(management, check, undefined, 'a')
    expect(await cursor()).toBe('b')
    await moveConsistencyCursor(management, check, 'b', 'c')
    await moveConsistencyCursor(management, check, 'b', undefined)
    expect(await cursor()).toBe('c')
    await moveConsistencyCursor(management, check, 'c', undefined)
    expect(await cursor()).toBeUndefined()
  })

  it('audits a run as whoever started it', async () => {
    await checkConsistency({ ...call(), source: 'operator' })
    const audits = await listAuditByTarget(management, { targetId: 'consistency' })
    expect(audits.at(-1)).toMatchObject({ action: 'consistency.check', source: 'operator' })
  })

  it('spreads more rows than a run reads over several runs', async () => {
    const agentIds = Array.from({ length: CHECK_LIMIT + 5 }, () => uuidv7())
    for (let i = 0; i < agentIds.length; i += 50)
      await Promise.all(
        agentIds.slice(i, i + 50).map((agentId) =>
          write({
            scope: agentScope(agentId),
            kind: 'fact',
            content: 'Orphan',
            sourceAgentId: agentId,
          }),
        ),
      )
    // One run reads at most CHECK_LIMIT IDs, so the orphans take a second run.
    const first = await checkConsistency(call())
    expect(first.complete).toBe(false)
    expect(first.counts.orphan_memory).toBeLessThanOrEqual(CHECK_LIMIT)
    const second = await checkConsistency(call())
    expect(second.complete).toBe(true)
    expect(first.counts.orphan_memory + second.counts.orphan_memory).toBeGreaterThanOrEqual(
      agentIds.length,
    )
  }, 120_000)

  it('records a failing check, keeps the others, and resumes it in the next run', async () => {
    const unregistered = uuidv7()
    await write({
      scope: agentScope(unregistered),
      kind: 'fact',
      content: 'Orphan',
      sourceAgentId: unregistered,
    })
    const prepare = vi.spyOn(env.MEMORY_DB, 'prepare').mockImplementation(() => {
      throw new Error('memory D1 is down')
    })
    const failed = await checkConsistency(call())
    expect(failed).toMatchObject({ complete: false, failed: ['orphan_memory'] })
    expect(await consistencyReport(call())).toEqual(failed)
    const audit = await listAuditByTarget(management, { targetId: 'consistency' })
    expect(JSON.parse(audit.at(-1)?.detailJson ?? '{}')).toMatchObject({
      complete: false,
      failed: ['orphan_memory'],
    })
    prepare.mockRestore()
    expect(findingsOf(await checkAll(), 'orphan_memory', unregistered)).toHaveLength(1)
  })
})

describe('overlapping purge runs', () => {
  it('lets one run hold a purge, and refuses a late page of a purged agent', async () => {
    const agentId = await newAgentId()
    const row = usageRecord({ chargedAgentId: agentId })
    await runInDurableObject(env.AGENTS.getByName(agentId), async (_, state) => {
      const local = await openLocalDb(state.storage)
      insertFullUsage(local.sql, { ...row, rateLimited: row.rateLimited ? 1 : 0 })
    })
    await agentService().deleteAgent(agentId)
    const later = Date.now() + PURGE_GRACE_MS + DAY

    const leaseId = uuidv7()
    const now = Date.now()
    expect(await claimPurgeLease(management, { agentId, leaseId, now, until: now + HOUR })).toBe(
      true,
    )
    expect(await continuePurge(call(later), agentId)).toMatchObject({ held: 'lease' })
    expect((await findAgentById(management, agentId))?.purgeState).toBe('management')
    await releasePurgeLease(management, agentId, leaseId)

    expect((await purgeAgent(call(later), agentId)).status).toBe('deleted')
    const totals = async () =>
      (await listUsageDailyByAgent(management, { chargedAgentId: agentId })).reduce(
        (sum, bucket) => sum + bucket.attempts,
        0,
      )
    expect(await totals()).toBe(1)
    // A run that read the same last page before the purge finished commits it afterwards.
    await expect(
      ingestUsage(management, agentId, 0, { rows: [row], through: 1, more: false }, later),
    ).rejects.toSatisfy(isConstraintError)
    expect(await totals()).toBe(1)
  })
})
