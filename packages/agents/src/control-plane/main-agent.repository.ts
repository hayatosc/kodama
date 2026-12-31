import type { ManagementDb } from './db.ts'
import type { MainAgentState } from '../protocol.ts'
import { prepareQuery, runBatch } from '../lib/reylo.ts'
import type { AuditEntry } from './audit.repository.ts'
import { auditByOpId } from './audit.service.ts'
import { queries } from './queries/index.ts'
import { findAgentById } from './registry.repository.ts'

export interface MainAgentRow {
  agentId: string
  updatedAt: number
  generation: number
}

export async function mainAgentRow(db: ManagementDb): Promise<MainAgentRow | undefined> {
  const row = await queries.getMainAgent.run(db)
  return row ?? undefined
}

export async function ensureMainAgent(db: ManagementDb, now: number): Promise<string | undefined> {
  const existing = await mainAgentRow(db)
  if (existing !== undefined) return existing.agentId
  const seedAudit = await auditByOpId(db, 'agent.create:installation:seed')
  if (seedAudit === undefined) return undefined
  await queries.insertMainAgentIfAbsent.run(db, {
    agentId: seedAudit.targetId,
    updatedAt: now,
  })
  return (await mainAgentRow(db))?.agentId
}

export async function resolveMainAgent(db: ManagementDb, now: number): Promise<string | undefined> {
  const state = await mainAgentState(db, now)
  return state.agentId
}

export async function mainAgentState(db: ManagementDb, now: number): Promise<MainAgentState> {
  await ensureMainAgent(db, now)
  const row = await mainAgentRow(db)
  if (row === undefined) return { generation: 0 }
  const agent = await findAgentById(db, row.agentId)
  const visible =
    agent !== undefined &&
    agent.kind === 'working' &&
    agent.status !== 'deleting' &&
    agent.status !== 'deleted'
      ? row.agentId
      : undefined
  return {
    ...(visible === undefined ? {} : { agentId: visible }),
    generation: row.generation,
    updatedAt: row.updatedAt,
  }
}

export async function activeMainAgent(
  db: ManagementDb,
  agentId: string,
  now: number,
): Promise<{ agentId: string; generation: number } | undefined> {
  let row = await queries.getMainAgentPermission.run(db, { agentId })
  if (row === null) {
    await ensureMainAgent(db, now)
    row = await queries.getMainAgentPermission.run(db, { agentId })
  }
  if (row === null || row.kind !== 'working' || row.status !== 'active') return undefined
  return { agentId: row.agentId, generation: row.generation }
}

export async function isMainAgent(
  db: ManagementDb,
  agentId: string,
  now: number,
): Promise<boolean> {
  return (await activeMainAgent(db, agentId, now)) !== undefined
}

export function insertMainAgentIfAbsentStatement(
  db: ManagementDb,
  agentId: string,
  updatedAt: number,
): D1PreparedStatement {
  return prepareQuery(db, queries.insertMainAgentIfAbsent, { agentId, updatedAt })
}

function mainAgentAuditStatement(
  db: ManagementDb,
  change: { agentId: string; previousAgentId?: string; generation: number },
  source: AuditEntry['source'],
  now: number,
): D1PreparedStatement {
  // The generation makes the operation unique; a write that lost the race records nothing.
  return prepareQuery(db, queries.insertMainAgentAudit, {
    opId: `agent.main:${change.agentId}:${change.generation}`,
    at: now,
    source,
    agentId: change.agentId,
    generation: change.generation,
    detailJson: JSON.stringify({
      previousAgentId: change.previousAgentId,
      generation: change.generation,
    }),
  })
}

export async function setMainAgent(
  db: ManagementDb,
  request: { agentId: string; expectedAgentId?: string; expectedGeneration: number },
  now: number,
  source: AuditEntry['source'] = 'operator',
): Promise<MainAgentState & { status: 'applied' | 'conflict' }> {
  await ensureMainAgent(db, now)
  const current = await mainAgentRow(db)
  if (current === undefined) {
    if (request.expectedGeneration !== 0) {
      return { status: 'conflict', generation: 0 }
    }
    const [inserted] = await runBatch(db, [
      prepareQuery(db, queries.insertMainAgentInitial, {
        agentId: request.agentId,
        updatedAt: now,
      }),
      mainAgentAuditStatement(db, { agentId: request.agentId, generation: 1 }, source, now),
    ])
    if (!inserted?.results.length) return { status: 'conflict', generation: 0 }
    return { status: 'applied', agentId: request.agentId, generation: 1, updatedAt: now }
  }
  if (
    request.expectedGeneration !== current.generation ||
    (request.expectedAgentId !== undefined && request.expectedAgentId !== current.agentId)
  ) {
    return { status: 'conflict', ...(await mainAgentState(db, now)) }
  }
  const generation = current.generation + 1
  const [updated] = await runBatch(db, [
    prepareQuery(db, queries.updateMainAgent, {
      agentId: request.agentId,
      updatedAt: now,
      expectedAgentId: current.agentId,
      expectedGeneration: current.generation,
    }),
    mainAgentAuditStatement(
      db,
      { agentId: request.agentId, previousAgentId: current.agentId, generation },
      source,
      now,
    ),
  ])
  if (!updated?.results.length) {
    return { status: 'conflict', ...(await mainAgentState(db, now)) }
  }
  return { status: 'applied', agentId: request.agentId, generation, updatedAt: now }
}
