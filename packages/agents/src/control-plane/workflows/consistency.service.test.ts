/**
 * Each anomaly of the daily consistency check is created and found, fixed only where the check
 * narrows access or repeats a commitment, and a run over many rows or a failing check resumes.
 *
 * @module
 */
import { env } from 'cloudflare:workers'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vite-plus/test'
import { runBatch } from '../../lib/reylo.ts'
import { uuidv7 } from '../../lib/uuid.ts'
import { agentScope } from '../../memory/store/db.ts'
import { agentService, management, newAgentId, seedOnce } from '../../testing/management.ts'
import { write } from '../../testing/memory.ts'
import { modelResponse } from '../../testing/rpc.ts'
import {
  listAllCredentialGrants,
  listAuditByTarget,
  updateAgentVersionsStatement,
} from '../../testing/test-db.repository.ts'
import { defaultAgentSettings } from '../config.ts'
import { managementDb } from '../db.ts'
import { createAgentModels } from '../models.ts'
import { findAgentById, insertAgentStatement } from '../registry.repository.ts'
import { insertConfigVersionStatement } from '../versions.repository.ts'
import { expireGrantStatements } from '../consistency.repository.ts'
import { CHECK_LIMIT, checkConsistency, consistencyReport } from './consistency.service.ts'
import { upsertSetting } from '../settings.repository.ts'
import { PURGE_GRACE_MS } from './lifecycle.service.ts'
import { agentR2Prefixes, purgeAgent } from './purge.service.ts'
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

async function credential(provider = 'openai') {
  return agentService().putCredential({
    requestId: uuidv7(),
    provider,
    secret: `sk-consistency-${uuidv7()}`,
  })
}

describe('reported anomalies', () => {
  it('reports a current version that references a revoked credential', async () => {
    const own = await credential()
    const agentId = await newAgentId()
    await agentService().grantCredential(own.credentialId, agentId)
    await agentService().assignCredential(own.credentialId, agentId)
    await agentService().revokeCredential(own.credentialId)
    const found = findingsOf(await checkAll(), 'credential_status', agentId)
    expect(found).toEqual([
      expect.objectContaining({
        action: 'reported',
        credentialId: own.credentialId,
        detail: 'openai credential is revoked',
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
        settingsJson: JSON.stringify(defaultAgentSettings(env)),
        schemaVersion: 1,
        source: 'system',
        comment: null,
        createdAt: now,
      }),
    ])
    expect(findingsOf(await checkAll(), 'coverage', agentId)).toEqual([
      expect.objectContaining({ action: 'reported' }),
    ])
  })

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
      expect.objectContaining({ detail: 'memory of an unregistered agent', action: 'reported' }),
    ])
    expect(findingsOf(findings, 'orphan_memory', deleting)).toEqual([])
    expect(findingsOf(findings, 'orphan_memory', active)).toEqual([])
  })
})

describe('fixed anomalies', () => {
  it('removes a grant only after no version has used it for 30 days', async () => {
    const own = await credential()
    const agentId = await newAgentId()
    await agentService().grantCredential(own.credentialId, agentId)
    const granted = async () =>
      (await listAllCredentialGrants(management)).some(
        (grant) => grant.agentId === agentId && grant.credentialId === own.credentialId,
      )
    const now = Date.now()
    expect(findingsOf(await checkAll(now), 'unused_grant', agentId)).toEqual([])
    expect(findingsOf(await checkAll(now + 29 * DAY), 'unused_grant', agentId)).toEqual([])
    expect(await granted()).toBe(true)
    expect(findingsOf(await checkAll(now + 31 * DAY), 'unused_grant', agentId)).toEqual([
      expect.objectContaining({ action: 'removed', credentialId: own.credentialId }),
    ])
    expect(await granted()).toBe(false)
    expect(
      (await listAuditByTarget(management, { targetId: agentId })).map((a) => a.action),
    ).toContain('credential.grant.expire')
    // The grants its current version references stay.
    expect(
      (await listAllCredentialGrants(management)).filter((grant) => grant.agentId === agentId),
    ).toHaveLength(2)
  })

  it('keeps a grant that is used again before the 30 days pass', async () => {
    const own = await credential()
    const agentId = await newAgentId()
    await agentService().grantCredential(own.credentialId, agentId)
    const now = Date.now()
    await checkAll(now)
    await agentService().assignCredential(own.credentialId, agentId)
    await checkAll(now + DAY)
    await agentService().unassignCredential(own.credentialId, agentId)
    await agentService().grantCredential(own.credentialId, agentId)
    // The assignment replaced its previous credential, whose grant does go after 30 days.
    const removed = findingsOf(await checkAll(now + 31 * DAY), 'unused_grant', agentId)
    expect(removed.filter((finding) => finding.detail.includes(own.credentialId))).toEqual([])
  })

  it('keeps a grant that is referenced again between the read and the removal', async () => {
    const own = await credential()
    const agentId = await newAgentId()
    await agentService().grantCredential(own.credentialId, agentId)
    const now = Date.now()
    await checkAll(now)
    // Read as unused for 31 days, then assigned before the removal runs.
    await agentService().assignCredential(own.credentialId, agentId)
    const results = await runBatch(
      management,
      expireGrantStatements(management, {
        credentialId: own.credentialId,
        agentId,
        before: now + DAY,
        opId: `credential.grant.expire:${own.credentialId}:${agentId}:race`,
        at: now + 31 * DAY,
        detailJson: '{}',
      }),
    )
    expect(results.map((result) => result.meta.changes)).toEqual([0, 0])
    expect(
      (await listAllCredentialGrants(management)).some(
        (grant) => grant.agentId === agentId && grant.credentialId === own.credentialId,
      ),
    ).toBe(true)
    expect(
      (await listAuditByTarget(management, { targetId: agentId })).map((a) => a.action),
    ).not.toContain('credential.grant.expire')
  })

  it('resumes a purge stuck for a day', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => modelResponse())
    const agentId = await newAgentId()
    await agentService().deleteAgent(agentId)
    const later = Date.now() + PURGE_GRACE_MS + 2 * DAY
    expect(findingsOf(await checkAll(later), 'stuck_purge', agentId)).toEqual([
      expect.objectContaining({
        action: 'resumed',
        detail: 'purge stuck at management; now deleted',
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
      expect.objectContaining({ action: 'repushed', detail: 'applied 0 of 1; after re-push 1' }),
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
      }),
    ])
    expect(findingsOf(findings, 'stuck_purge', healthy)).toEqual([
      expect.objectContaining({
        action: 'resumed',
        detail: 'purge stuck at management; now deleted',
      }),
    ])
  })

  it('starts over from unreadable stored cursors and reports', async () => {
    await upsertSetting(management, 'consistency_cursor', '{not json')
    await upsertSetting(management, 'consistency_report', JSON.stringify({ findings: 'old' }))
    expect(await consistencyReport(call())).toBeUndefined()
    const report = await checkConsistency(call())
    expect(await consistencyReport(call())).toEqual(report)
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
