import * as v from 'valibot'
import { safeFailure } from '../shared/errors.ts'
import { runBatch } from '../shared/reylo.ts'
import { memoryDb } from '../domains/memory/store/db.ts'
import { listMemoryAgentIds } from '../domains/memory/store/purge.ts'
import type { ConsistencyCheck, ConsistencyFinding, ConsistencyReport } from '../protocol.ts'
import { auditStatement } from '../domains/registry/audit.ts'
import { PURGE_STATES } from '../domains/registry/db.ts'
import {
  listAgentStatuses,
  listReauthAgents,
  listStuckPurges,
  listUncoveredAgents,
  listVersionDrift,
  moveConsistencyCursor,
  readConsistencyCursors,
} from '../domains/registry/consistency.ts'
import { findSettingJson, upsertSetting } from '../domains/registry/settings.ts'
import { pushDesired } from '../domains/registry/agents.ts'
import { continuePurge } from './purge.ts'
import type { PurgeCall, PurgeHold } from './purge.ts'

export const CHECK_LIMIT = 500
const DRIFT_AFTER_MS = 60 * 60_000
const STUCK_PURGE_AFTER_MS = 24 * 60 * 60_000
const MAX_FINDINGS = 100

const CONSISTENCY_CHECKS = [
  'credential_status',
  'coverage',
  'stuck_purge',
  'orphan_memory',
  'version_drift',
] as const satisfies readonly ConsistencyCheck[]

interface CheckResult {
  findings: ConsistencyFinding[]
  next?: string
}

function nextCursor(keys: readonly string[]): string | undefined {
  return keys.length >= CHECK_LIMIT ? keys.at(-1) : undefined
}

async function credentialStatus(call: PurgeCall, cursor: string): Promise<CheckResult> {
  const rows = await listReauthAgents(call.db, { cursor, limit: CHECK_LIMIT })
  return {
    findings: rows.map((row) => ({
      check: 'credential_status',
      agentId: row.agentId,
      credentialId: row.credentialId,
      detail: `${row.provider} credential is needs_reauth`,
      facts: { provider: row.provider, credentialStatus: 'needs_reauth' },
      action: 'reported',
    })),
    next: nextCursor(rows.map((row) => row.agentId)),
  }
}

async function coverage(call: PurgeCall, cursor: string): Promise<CheckResult> {
  const rows = await listUncoveredAgents(call.db, { cursor, limit: CHECK_LIMIT })
  return {
    findings: rows.map((row) => ({
      check: 'coverage',
      agentId: row.agentId,
      detail: `no credential for ${row.provider ?? 'its model provider'}`,
      facts: row.provider === null ? {} : { provider: row.provider },
      action: 'reported',
    })),
    next: nextCursor(rows.map((row) => row.agentId)),
  }
}

const HOLD_REASONS: Record<PurgeHold, string> = {
  lease: 'another purge run in progress',
  stop: 'an object that has not confirmed its stop',
  usage: 'an unfinished invocation',
  memory_job: 'a memory job still running about the agent',
}

async function stuckPurges(call: PurgeCall, cursor: string): Promise<CheckResult> {
  const rows = await listStuckPurges(call.db, {
    cursor,
    limit: CHECK_LIMIT,
    before: call.now - STUCK_PURGE_AFTER_MS,
  })
  const findings: ConsistencyFinding[] = []
  for (const row of rows) {
    const from = row.purgeState ?? 'management'
    try {
      const { row: after, held } = await continuePurge(call, row.agentId)
      const to = after.status === 'deleted' ? 'deleted' : (after.purgeState ?? 'management')
      findings.push({
        check: 'stuck_purge',
        agentId: row.agentId,
        detail: held
          ? `purge stuck at ${from}; now ${to}, held back by ${HOLD_REASONS[held]}`
          : `purge stuck at ${from}; now ${to}${to === from ? ', continuing within run bounds' : ''}`,
        facts: { purgeFrom: from, purgeTo: to, ...(held ? { heldBy: held } : {}) },
        action: held && to === from ? 'reported' : 'resumed',
      })
    } catch (error) {
      const failure = safeFailure(error)
      findings.push({
        check: 'stuck_purge',
        agentId: row.agentId,
        detail: `purge stuck at ${from}; resuming failed (${failure})`,
        facts: { purgeFrom: from, failure },
        action: 'reported',
      })
    }
  }
  return { findings, next: nextCursor(rows.map((row) => row.agentId)) }
}

async function orphanMemory(call: PurgeCall, cursor: string): Promise<CheckResult> {
  const agentIds = await listMemoryAgentIds(memoryDb(call.env.MEMORY_DB), {
    cursor,
    limit: CHECK_LIMIT,
  })
  const statuses = new Map(
    (await listAgentStatuses(call.db, agentIds)).map((row) => [row.agentId, row.status]),
  )
  const findings: ConsistencyFinding[] = []
  for (const agentId of agentIds) {
    const status = statuses.get(agentId)
    if (status !== undefined && status !== 'deleted') continue
    findings.push({
      check: 'orphan_memory',
      agentId,
      detail:
        status === undefined ? 'memory of an unregistered agent' : 'memory of a deleted agent',
      facts: { agentStatus: status === undefined ? 'unregistered' : 'deleted' },
      action: 'reported',
    })
  }
  return { findings, next: nextCursor(agentIds) }
}

async function versionDrift(call: PurgeCall, cursor: string): Promise<CheckResult> {
  const rows = await listVersionDrift(call.db, {
    cursor,
    limit: CHECK_LIMIT,
    before: call.now - DRIFT_AFTER_MS,
  })
  const findings: ConsistencyFinding[] = []
  for (const row of rows) {
    const drift = `applied ${row.appliedVersion} of ${row.currentVersion}`
    const versions = { appliedVersion: row.appliedVersion, currentVersion: row.currentVersion }
    try {
      const apply = await pushDesired(call, row.agentId)
      const advanced = apply.appliedVersion > row.appliedVersion
      findings.push({
        check: 'version_drift',
        agentId: row.agentId,
        detail: advanced
          ? `${drift}; after re-push ${apply.appliedVersion}`
          : `${drift}; re-push did not apply (${apply.state})`,
        facts: {
          ...versions,
          repush: { state: apply.state, appliedVersion: apply.appliedVersion },
        },
        action: advanced ? 'repushed' : 'reported',
      })
    } catch (error) {
      const failure = safeFailure(error)
      findings.push({
        check: 'version_drift',
        agentId: row.agentId,
        detail: `${drift}; re-push failed (${failure})`,
        facts: { ...versions, failure },
        action: 'reported',
      })
    }
  }
  return { findings, next: nextCursor(rows.map((row) => row.agentId)) }
}

const RUNNERS: Record<ConsistencyCheck, (call: PurgeCall, cursor: string) => Promise<CheckResult>> =
  {
    credential_status: credentialStatus,
    coverage,
    stuck_purge: stuckPurges,
    orphan_memory: orphanMemory,
    version_drift: versionDrift,
  }

const CheckSchema = v.picklist(CONSISTENCY_CHECKS)
const ReportSchema = v.object({
  startedAt: v.number(),
  finishedAt: v.number(),
  complete: v.boolean(),
  failed: v.array(CheckSchema),
  counts: v.object({
    credential_status: v.number(),
    coverage: v.number(),
    stuck_purge: v.number(),
    orphan_memory: v.number(),
    version_drift: v.number(),
  }),
  findings: v.array(
    v.object({
      check: CheckSchema,
      agentId: v.string(),
      credentialId: v.optional(v.string()),
      detail: v.string(),
      facts: v.optional(
        v.object({
          provider: v.optional(v.string()),
          credentialStatus: v.optional(v.picklist(['needs_reauth'])),
          purgeFrom: v.optional(v.picklist(PURGE_STATES)),
          purgeTo: v.optional(v.picklist([...PURGE_STATES, 'deleted'])),
          heldBy: v.optional(v.picklist(['lease', 'stop', 'usage', 'memory_job'])),
          agentStatus: v.optional(v.picklist(['unregistered', 'deleted'])),
          appliedVersion: v.optional(v.number()),
          currentVersion: v.optional(v.number()),
          repush: v.optional(
            v.object({
              state: v.picklist(['applied', 'pending', 'stale', 'failed']),
              appliedVersion: v.number(),
            }),
          ),
          failure: v.optional(v.string()),
        }),
      ),
      action: v.picklist(['reported', 'resumed', 'repushed']),
    }),
  ),
})

async function storedSetting<T extends v.GenericSchema>(
  call: Pick<PurgeCall, 'db'>,
  key: 'consistency_report',
  schema: T,
): Promise<v.InferOutput<T> | undefined> {
  const raw = await findSettingJson(call.db, key)
  if (raw === undefined) return undefined
  let json: unknown
  try {
    json = JSON.parse(raw)
  } catch {
    console.warn(`Ignoring unreadable ${key}`)
    return undefined
  }
  const parsed = v.safeParse(schema, json)
  if (parsed.success) return parsed.output
  console.warn(`Ignoring unreadable ${key}`)
  return undefined
}

export async function checkConsistency(call: PurgeCall): Promise<ConsistencyReport> {
  const cursors = await readConsistencyCursors(call.db)
  const counts: Record<ConsistencyCheck, number> = {
    credential_status: 0,
    coverage: 0,
    stuck_purge: 0,
    orphan_memory: 0,
    version_drift: 0,
  }
  const findings: ConsistencyFinding[] = []
  const failed: ConsistencyCheck[] = []
  let complete = true
  for (const check of CONSISTENCY_CHECKS) {
    try {
      const read = cursors.get(check)
      const result = await RUNNERS[check](call, read ?? '')
      counts[check] = result.findings.length
      findings.push(...result.findings)
      if (result.next !== undefined) complete = false
      await moveConsistencyCursor(call.db, check, read, result.next)
    } catch (error) {
      console.error(`Consistency check ${check} failed`, safeFailure(error))
      failed.push(check)
      complete = false
    }
  }
  const report: ConsistencyReport = {
    startedAt: call.now,
    finishedAt: Math.max(call.now, Date.now()),
    complete,
    failed,
    counts,
    findings: findings.slice(0, MAX_FINDINGS),
  }
  await upsertSetting(call.db, 'consistency_report', JSON.stringify(report))
  await runBatch(call.db, [
    auditStatement(call.db, {
      opId: `consistency.check:${call.now}:${crypto.randomUUID()}`,
      at: call.now,
      source: call.source,
      action: 'consistency.check',
      targetKind: 'system',
      targetId: 'consistency',
      detail: { ...counts, complete, failed: [...failed] },
    }),
  ])
  return report
}

export async function consistencyReport(
  call: Pick<PurgeCall, 'db'>,
): Promise<ConsistencyReport | undefined> {
  return storedSetting(call, 'consistency_report', ReportSchema)
}
