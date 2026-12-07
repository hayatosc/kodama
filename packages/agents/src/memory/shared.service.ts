/**
 * Shared memory write service. The memory agent writes a shared record only when code finds it
 * backed by the records of at least two agents, so one agent's quirk or one poisoned conversation
 * cannot reach every agent. No person approves a change.
 *
 * @see docs/memory.md — Shared memory
 *
 * @module
 */
import { errorText } from '../lib/errors.ts'
import { planWrite, planSupersede } from './store/record-plans.ts'
import type { MemoryRecord, MemoryDb, RecordKind, Scope } from './store/db.ts'
import {
  activeRecordRevision,
  activeRecordsById,
  sharedSourceFence,
} from './store/records.repository.ts'
import { applyPlan, recordSharedRejection } from './store/records.service.ts'
import type { NewRecord } from './store/records.service.ts'
import { appliedResult } from './store/statements.repository.ts'
import type { OperationContext, OperationResult } from './store/statements.repository.ts'

/** The source agent of shared records, which belong to no single agent. */
export const SHARED_SOURCE_AGENT = 'memory'
/** Agents whose own active records must back a record brought into a space. */
export const MIN_SOURCE_AGENTS = 2

const SPACE_PATTERN = /^[a-z0-9-]{1,64}$/

/**
 * The scope of a shared space.
 *
 * @throws {@link TypeError} When `space` is not 1–64 lowercase letters, digits, or hyphens.
 */
export function sharedScope(space: string): Scope {
  if (!SPACE_PATTERN.test(space)) throw new TypeError(`Invalid shared space: ${space}`)
  return `shared:${space}`
}

/** A record to write to a shared space. */
export interface SharedWrite {
  space: string
  kind: RecordKind
  content: string
  importance?: number
  /** A team rule that agent records cannot override. */
  required?: boolean
  /** The active shared record of the space this one replaces. */
  replaces?: string
  /** The active records the write rests on. */
  sourceIds: readonly string[]
}

async function eligibleSources(
  db: MemoryDb,
  scope: Scope,
  jobScope: Scope,
  write: SharedWrite,
): Promise<string | MemoryRecord[]> {
  if (write.sourceIds.length === 0) return 'cite the records the write rests on'
  const sources = await activeRecordsById(db, write.sourceIds)
  if (sources.length !== new Set(write.sourceIds).size)
    return 'every source must be an active record'
  const agents = new Set(sources.filter((r) => r.scope.startsWith('agent:')).map((r) => r.scope))
  const reorganizes = jobScope === scope && sources.every((record) => record.scope === scope)
  if (agents.size < MIN_SOURCE_AGENTS && !reorganizes) {
    return `a shared record needs records of ${MIN_SOURCE_AGENTS} agents, or only records of ${scope} in its own consolidate job`
  }
  if (write.required === true && agents.size < MIN_SOURCE_AGENTS) {
    if (!sources.every((record) => record.required)) {
      return `a required record needs records of ${MIN_SOURCE_AGENTS} agents`
    }
  }
  return sources
}

/**
 * Check a shared write and apply it as one operation.
 *
 * @param jobScope - The scope of the consolidate job that writes.
 * @returns `rejected` with the reason when a check fails; the write then changes nothing but the
 * ledger.
 * @throws {@link TypeError} When the space name is invalid.
 */
export async function writeShared(
  db: MemoryDb,
  context: OperationContext,
  input: SharedWrite,
  jobScope: Scope,
): Promise<(OperationResult & { replayed: boolean }) | { status: 'rejected'; reason: string }> {
  const scope = sharedScope(input.space)
  const previous = await appliedResult(db, context.opId)
  if (previous?.status === 'applied') return { ...previous, replayed: true }
  const write = { ...input, content: input.content.trim() }
  const reject = async (reason: string) => {
    const result = await recordSharedRejection(db, context, scope, write.content, reason)
    if (result.status === 'applied') return result
    return { status: 'rejected' as const, reason }
  }
  const sources = await eligibleSources(db, scope, jobScope, write)
  if (typeof sources === 'string') return reject(sources)
  const record: NewRecord = {
    scope,
    kind: write.kind,
    content: write.content,
    origin: 'shared',
    sourceAgentId: SHARED_SOURCE_AGENT,
    ...(write.importance === undefined ? {} : { importance: write.importance }),
    ...(write.required === undefined ? {} : { required: write.required }),
    observedAt: context.now,
  }
  const replaces = write.replaces
  const old = replaces === undefined ? undefined : await activeRecordRevision(db, replaces)
  if (replaces !== undefined && old?.scope !== scope)
    return reject(`no active record ${replaces} in ${scope}`)
  try {
    return await applyPlan(db, context, async () => {
      const plan =
        replaces !== undefined && old !== undefined
          ? await planSupersede(db, context, {
              type: 'supersede',
              oldId: replaces,
              oldRevision: old.revision,
              record,
            })
          : await planWrite(db, context, { type: 'write', record })
      plan.statements.unshift(sharedSourceFence(db, sources))
      return plan
    })
  } catch (error) {
    if (!errorText(error).includes('CHECK constraint failed: shared_source_changed')) throw error
    return reject('a cited source changed before the shared write')
  }
}
