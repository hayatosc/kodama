/**
 * The daily consistency check: a bounded, resumable sweep that finds drift the immediate paths
 * let slip, fixes what only narrows access or repeats a commitment, and reports the rest.
 *
 * | Check               | Anomaly                                                        | Action   |
 * | ------------------- | -------------------------------------------------------------- | -------- |
 * | `credential_status` | a current version references a revoked or needs_reauth credential | report |
 * | `coverage`          | an agent has no credential for its model provider              | report   |
 * | `unused_grant`      | a grant no current version or MCP assignment used for 30 days  | remove   |
 * | `stuck_purge`       | a purge not finished 24 hours after it became due              | resume   |
 * | `orphan_memory`     | memory D1 data of an agent the registry lacks or has deleted   | report   |
 * | `version_drift`     | a desired version not applied for more than an hour            | re-push  |
 *
 * Each check reads at most {@link CHECK_LIMIT} rows per run after its own cursor, kept in
 * `consistency_cursors`, and commits its cursor before the next check starts, so a run that fails
 * part-way resumes from the last committed cursor. A run moves a cursor only from the one it read,
 * so overlapping runs never move another's progress back. Nothing in memory D1 or R2 is deleted here.
 *
 * @see docs/agents.md — Consistency check
 *
 * @module
 */
import * as v from 'valibot'
import { safeFailure } from '../../lib/errors.ts'
import { runBatch } from '../../lib/reylo.ts'
import { memoryDb } from '../../memory/store/db.ts'
import { listMemoryAgentIds } from '../../memory/store/purge.repository.ts'
import type { ConsistencyCheck, ConsistencyFinding, ConsistencyReport } from '../../protocol.ts'
import { auditStatement } from '../audit.service.ts'
import { PURGE_STATES } from '../db.ts'
import {
  expireGrantStatements,
  listAgentStatuses,
  listBadCredentialRefs,
  listGrantUse,
  listStuckPurges,
  listUncoveredAgents,
  listVersionDrift,
  markGrantReferencedStatement,
  markGrantUnreferencedStatement,
  moveConsistencyCursor,
  readConsistencyCursors,
} from '../consistency.repository.ts'
import { findSettingJson, upsertSetting } from '../settings.repository.ts'
import { pushDesired } from './agents.service.ts'
import { continuePurge } from './purge.service.ts'
import type { PurgeCall, PurgeHold } from './purge.service.ts'

/** Rows each check reads per run. */
export const CHECK_LIMIT = 500
/** How long a desired version may stay unapplied before it counts as drift. */
export const DRIFT_AFTER_MS = 60 * 60_000
/** How long a due purge may stay unfinished before it counts as stuck. */
export const STUCK_PURGE_AFTER_MS = 24 * 60 * 60_000
/** How long a grant may go unused before it is removed. */
export const UNUSED_GRANT_AFTER_MS = 30 * 24 * 60 * 60_000
/** Findings kept in the stored report. */
const MAX_FINDINGS = 100

/** The checks in the order a run makes them. */
export const CONSISTENCY_CHECKS = [
  'credential_status',
  'coverage',
  'unused_grant',
  'stuck_purge',
  'orphan_memory',
  'version_drift',
] as const satisfies readonly ConsistencyCheck[]

/** What one check found in its page, and the cursor to continue from; none once it reached the end. */
interface CheckResult {
  findings: ConsistencyFinding[]
  next?: string
}

/** The cursor after a page: its last key when the page was full, none when the check reached the end. */
function nextCursor(keys: readonly string[]): string | undefined {
  return keys.length >= CHECK_LIMIT ? keys.at(-1) : undefined
}

async function credentialStatus(call: PurgeCall, cursor: string): Promise<CheckResult> {
  const rows = await listBadCredentialRefs(call.db, { cursor, limit: CHECK_LIMIT })
  return {
    findings: rows.map((row) => ({
      check: 'credential_status',
      agentId: row.agentId,
      credentialId: row.credentialId,
      detail: `${row.provider} credential is ${row.credentialStatus}`,
      facts: {
        provider: row.provider,
        ...(row.credentialStatus === 'revoked' || row.credentialStatus === 'needs_reauth'
          ? { credentialStatus: row.credentialStatus }
          : {}),
      },
      action: 'reported',
    })),
    next: nextCursor(rows.map((row) => row.cursorKey)),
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

async function unusedGrants(call: PurgeCall, cursor: string): Promise<CheckResult> {
  const rows = await listGrantUse(call.db, { cursor, limit: CHECK_LIMIT })
  // A grant found unreferenced is unused from this read on, not from when the run started: it may
  // have been used in between. The generation and grant ID guard the time after the read.
  const readAt = Math.max(call.now, Date.now())
  const before = call.now - UNUSED_GRANT_AFTER_MS
  const statements: D1PreparedStatement[] = []
  const expiring: { at: number; finding: ConsistencyFinding }[] = []
  for (const row of rows) {
    const grant = { credentialId: row.credentialId, agentId: row.agentId }
    if (row.referenced) {
      if (row.unreferencedSince !== null)
        statements.push(markGrantReferencedStatement(call.db, grant))
    } else if (row.unreferencedSince === null) {
      statements.push(
        markGrantUnreferencedStatement(call.db, {
          ...grant,
          since: readAt,
          generation: row.referenceGeneration,
          grantId: row.grantId,
        }),
      )
    } else if (row.unreferencedSince <= before) {
      statements.push(
        ...expireGrantStatements(call.db, {
          ...grant,
          before,
          opId: `credential.grant.expire:${row.credentialId}:${row.agentId}:${row.unreferencedSince}`,
          at: call.now,
          detailJson: JSON.stringify({
            credentialId: row.credentialId,
            unreferencedSince: row.unreferencedSince,
          }),
        }),
      )
      expiring.push({
        at: statements.length - 1,
        finding: {
          check: 'unused_grant',
          agentId: row.agentId,
          credentialId: row.credentialId,
          detail: `grant unused since ${new Date(row.unreferencedSince).toISOString()}`,
          facts: { unusedSince: row.unreferencedSince },
          action: 'removed',
        },
      })
    }
  }
  const results = await runBatch(call.db, statements)
  // A grant referenced again after the read is kept, and is not a finding.
  const findings = expiring
    .filter(({ at }) => (results[at]?.meta.changes ?? 0) > 0)
    .map(({ finding }) => finding)
  return { findings, next: nextCursor(rows.map((row) => row.cursorKey)) }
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
      // A step that used up this run's bounds made progress, and the next purge run continues it.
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
      // One agent's failure is reported and does not hold back the rest of the page.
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
    // Provisioning, pausing, and deleting agents are mid-change; the purge removes a deleting one's data.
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
    unused_grant: unusedGrants,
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
    unused_grant: v.number(),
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
          credentialStatus: v.optional(v.picklist(['revoked', 'needs_reauth'])),
          unusedSince: v.optional(v.number()),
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
      action: v.picklist(['reported', 'removed', 'resumed', 'repushed']),
    }),
  ),
})

/**
 * A stored setting parsed with `schema`, or `undefined` when it is missing or unreadable. The
 * report is rebuilt by the next run, so a hand-edited or older row must not stop the checks.
 */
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

/**
 * Run every check once, within its bound. A failing check is recorded and skipped; the others
 * still run. The report is stored for {@link consistencyReport}, and the run is audited as
 * `consistency.check` with its counts and whether it was complete.
 */
export async function checkConsistency(call: PurgeCall): Promise<ConsistencyReport> {
  const cursors = await readConsistencyCursors(call.db)
  const counts: Record<ConsistencyCheck, number> = {
    credential_status: 0,
    coverage: 0,
    unused_grant: 0,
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

/** The latest stored run, or `undefined` before the first or when the stored one is unreadable. */
export async function consistencyReport(
  call: Pick<PurgeCall, 'db'>,
): Promise<ConsistencyReport | undefined> {
  return storedSetting(call, 'consistency_report', ReportSchema)
}
